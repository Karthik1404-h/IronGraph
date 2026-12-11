export type TrackingType =
  | 'weighted_reps'
  | 'bodyweight_reps'
  | 'distance_speed'
  | 'duration'
  | 'reps_only';

export type CardioField = 'distance' | 'speed' | 'duration';

export type ExerciseLike = {
  id?: string;
  name: string;
  category?: string | null;
  target?: string | null;
  muscle_group?: string | null;
  equipment?: string | null;
  tracking_type?: TrackingType | string | null;
  bw_multiplier?: number | null;
};

export type WorkoutSetMetrics = {
  weight?: number | null;
  reps?: number | null;
  distance_km?: number | null;
  speed_kmh?: number | null;
  duration_seconds?: number | null;
  bodyweight_kg?: number | null;
};

export type PersonalRecord = {
  weight: number;
  reps: number;
  distance_km: number;
  speed_kmh: number;
  duration_seconds: number;
};

export const TRACKING_TYPE_OPTIONS: Array<{
  value: TrackingType;
  label: string;
  shortLabel: string;
  emoji: string;
  description: string;
}> = [
  {
    value: 'weighted_reps',
    label: 'Weight & Reps',
    shortLabel: 'Weighted',
    emoji: '🏋️',
    description: 'Barbells, dumbbells, cables, machines (kg × reps)',
  },
  {
    value: 'bodyweight_reps',
    label: 'Bodyweight & Reps',
    shortLabel: 'Bodyweight',
    emoji: '🤸',
    description: 'Calisthenics with optional +weight (uses bodyweight × multiplier)',
  },
  {
    value: 'distance_speed',
    label: 'Distance, Speed & Time',
    shortLabel: 'Cardio',
    emoji: '🏃',
    description: 'Running, cycling, treadmill — enter any 2, auto-calculates the 3rd',
  },
  {
    value: 'duration',
    label: 'Timed / Hold',
    shortLabel: 'Timed',
    emoji: '⏱️',
    description: 'Planks, static holds, jump rope (seconds)',
  },
  {
    value: 'reps_only',
    label: 'Reps Only',
    shortLabel: 'Reps Only',
    emoji: '🥊',
    description: 'Boxing, kicks, drills, stretches (reps without weight)',
  },
];

const DISTANCE_EQUIPMENT = new Set([
  'stationary bike',
  'elliptical machine',
  'stepmill machine',
  'upper body ergometer',
  'skierg machine',
]);

const NON_DISTANCE_EQUIPMENT = new Set([
  'barbell',
  'dumbbell',
  'kettlebell',
  'cable',
  'ez barbell',
  'smith machine',
  'trap bar',
  'band',
  'resistance band',
  'medicine ball',
  'stability ball',
  'bosu ball',
  'wheel roller',
  'roller',
  'hammer',
  'tire',
  'sled machine',
]);

const VALID_TRACKING_TYPES = new Set<TrackingType>([
  'weighted_reps',
  'bodyweight_reps',
  'distance_speed',
  'duration',
  'reps_only',
]);

/**
 * Resolves the tracking type for an exercise, using its persisted `tracking_type`
 * when present or inferring it deterministically from name, category, and equipment.
 */
export function resolveTrackingType(exercise: ExerciseLike): TrackingType {
  if (
    exercise.tracking_type &&
    VALID_TRACKING_TYPES.has(exercise.tracking_type as TrackingType)
  ) {
    return exercise.tracking_type as TrackingType;
  }

  const name = (exercise.name || '').toLowerCase();
  const category = (exercise.category || '').toLowerCase();
  const equipment = (exercise.equipment || '').toLowerCase();

  const isDistanceKeyword = /\b(runs?|running|jogs?|jogging|walks?|walking|sprints?|sprinting|treadmill|cycling|biking|stationary bike|elliptical|stepmill|cycle cross trainer|wheel run|swimming|swim|hiking|hike|rowing|ski ergometer|hands bike)\b/.test(name);
  const isNonDistanceMovement = /\b(lunges?|medicine ball|air bike|farmer'?s? walk|waiter walk|suitcase walk|crab walk|wall walk|monster walk|bear crawl|inchworm)\b/.test(name);

  if (
    DISTANCE_EQUIPMENT.has(equipment) ||
    (
      isDistanceKeyword &&
      !isNonDistanceMovement &&
      !NON_DISTANCE_EQUIPMENT.has(equipment)
    )
  ) {
    return 'distance_speed';
  }

  if (
    (/\b(planks?|holds?|wall sits?|dead hangs?|active hangs?|l-sits?|v-sits?|planche|front lever|back lever|human flag|maltese|jump rope|skipping|battling ropes?)\b/.test(name) &&
      !/\b(reps|raises|push[- ]?ups?|pull[- ]?ups?|rear fly|taps?)\b/.test(name) &&
      equipment !== 'dumbbell' &&
      equipment !== 'barbell')
  ) {
    return 'duration';
  }

  if (
    /\b(punch(es|ing)?|jabs?|hooks?|uppercuts?|shadow ?box(ing)?|sparring|roundhouse|front kicks?|side kicks?|high kicks?|kicks?|kicking|jumping jacks?)\b/.test(name) &&
    !NON_DISTANCE_EQUIPMENT.has(equipment)
  ) {
    return 'reps_only';
  }

  if (equipment === 'body weight' || category === 'calisthenics') {
    return 'bodyweight_reps';
  }

  return 'weighted_reps';
}

/**
 * Returns the biomechanical bodyweight multiplier for calisthenics volume
 * (e.g., 1.0 for pull-ups/dips, 0.65 for push-ups, 0.7 for squats/lunges, 0.45 for core).
 */
export function resolveBwMultiplier(exercise: ExerciseLike): number {
  if (
    typeof exercise.bw_multiplier === 'number' &&
    Number.isFinite(exercise.bw_multiplier) &&
    exercise.bw_multiplier > 0
  ) {
    return exercise.bw_multiplier;
  }

  const name = (exercise.name || '').toLowerCase();
  const category = (exercise.category || '').toLowerCase();

  if (/\b(bench dips?|floor dips?|triceps dips floor)\b/.test(name)) {
    return 0.65;
  }
  if (/\b(pull[- ]?ups?|chin[- ]?ups?|muscle[- ]?ups?|dips?|handstand push[- ]?ups?|skin the cat)\b/.test(name)) {
    return 1.0;
  }
  if (/\b(push[- ]?ups?|pushups?)\b/.test(name)) {
    if (/\bincline\b/.test(name)) return 0.5;
    if (/\bdecline\b/.test(name)) return 0.75;
    return 0.65;
  }
  if (/\b(inverted rows?|australian|body rows?|bodyweight.*rows?|suspended rows?)\b/.test(name)) {
    return 0.6;
  }
  if (/\b(squats?|lunges?|calf raises?|calves|step[- ]?ups?|glutes?|bridges?|hip thrusts?)\b/.test(name)) {
    return 0.7;
  }
  if (
    category === 'waist' ||
    /\b(sit[- ]?ups?|crunch(es)?|leg raises?|windshield|dragon flag|hollow|arch|mountain climbers?|toes to bar|flutters?)\b/.test(name)
  ) {
    return 0.45;
  }

  return 1.0;
}

export function getExerciseEmoji(exercise: ExerciseLike): string {
  const type = resolveTrackingType(exercise);
  switch (type) {
    case 'distance_speed':
      return '🏃';
    case 'duration':
      return '⏱️';
    case 'reps_only':
      return /\b(punch|jab|hook|cross|uppercut|kick|box|spar)/i.test(exercise.name || '') ? '🥊' : '🔢';
    case 'bodyweight_reps':
      return '🤸';
    case 'weighted_reps':
    default:
      return '🏋️';
  }
}

export const VALID_ERROR_CODES_FOR_MISSING_COLUMN = new Set(['42703', 'PGRST204']);

/**
 * Returns true when a Supabase/PostgREST error indicates a column from a pending
 * SQL migration does not exist yet in the database schema.
 */
export function isMissingColumnError(error: any): boolean {
  if (!error) return false;
  const code = String(error.code || '');
  const msg = String(error.message || '').toLowerCase();
  return (
    VALID_ERROR_CODES_FOR_MISSING_COLUMN.has(code) ||
    msg.includes('does not exist') ||
    msg.includes('could not find the')
  );
}

export function formatDecimalCompact(val: number, maxDecimals = 2): string {
  if (!Number.isFinite(val) || val <= 0) return '';
  return String(Number(val.toFixed(maxDecimals)));
}

/**
 * Parses either a clock string (`"5:30"` -> 5.5, `"1:05:00"` -> 65) or a plain
 * decimal/number string (`"5.5"` -> 5.5, `"30"` -> 30) into total minutes.
 */
export function parseClockOrMinutesToMinutes(input: string): number {
  const trimmed = String(input || '').trim().replace(',', '.');
  if (!trimmed) return 0;

  if (trimmed.includes(':')) {
    const rawParts = trimmed.split(':');
    const nums = rawParts.map((p) => (p.trim() === '' ? 0 : parseFloat(p)));
    if (nums.some((n) => !Number.isFinite(n) || n < 0)) {
      return 0;
    }
    if (nums.length === 2) {
      return nums[0] + nums[1] / 60;
    }
    if (nums.length === 3) {
      return nums[0] * 60 + nums[1] + nums[2] / 60;
    }
  }

  const numeric = parseFloat(trimmed);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : 0;
}

/**
 * Formats minutes as `M:SS` (e.g. `5.5` -> `"5:30"`, `15` -> `"15:00"`).
 */
export function formatMinutesAsClock(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return '';
  const totalSec = Math.round(minutes * 60);
  if (totalSec <= 0) return '';
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

/**
 * Given current string values for distance (km), speed (km/h), and duration (minutes),
 * plus which field just changed and the rolling history of the last 2 user-edited fields,
 * auto-computes the remaining 3rd field whenever 2 valid positive inputs are present.
 */
export function recomputeCardioFields(
  current: { distance: string; speed: string; duration: string },
  changedField: CardioField,
  newValue: string,
  prevEditedFields: CardioField[] = []
): {
  distance: string;
  speed: string;
  duration: string;
  editedFields: CardioField[];
  autoField: CardioField | null;
} {
  const next = { ...current, [changedField]: newValue };
  const editedFields = [
    ...prevEditedFields.filter((f) => f !== changedField),
    changedField,
  ].slice(-2);

  if (editedFields.length < 2) {
    return { ...next, editedFields, autoField: null };
  }

  const d = parseFloat(next.distance.replace(',', '.'));
  const s = parseFloat(next.speed.replace(',', '.'));
  const t = parseClockOrMinutesToMinutes(next.duration); // minutes

  const allFields: CardioField[] = ['distance', 'speed', 'duration'];
  const targetField = allFields.find((f) => !editedFields.includes(f)) || null;
  if (!targetField) {
    return { ...next, editedFields, autoField: null };
  }

  if (targetField === 'speed') {
    if (d > 0 && t > 0) {
      next.speed = formatDecimalCompact(d / (t / 60));
    } else {
      next.speed = '';
    }
  } else if (targetField === 'duration') {
    if (d > 0 && s > 0) {
      next.duration = formatMinutesAsClock((d / s) * 60);
    } else {
      next.duration = '';
    }
  } else if (targetField === 'distance') {
    if (s > 0 && t > 0) {
      next.distance = formatDecimalCompact(s * (t / 60));
    } else {
      next.distance = '';
    }
  }

  return { ...next, editedFields, autoField: targetField };
}

/**
 * Computes effective volume in kg for a single set.
 * For bodyweight_reps, uses `(bodyweight * bw_multiplier + extraWeight) * reps`.
 */
export function getSetVolumeKg(
  set: WorkoutSetMetrics,
  exercise: ExerciseLike,
  fallbackBodyweightKg?: number | null
): number {
  const type = resolveTrackingType(exercise);
  const weight = Number(set.weight) || 0;
  const reps = Number(set.reps) || 0;

  if (type === 'weighted_reps') {
    return weight * reps;
  }

  if (type === 'bodyweight_reps') {
    if (reps <= 0) return 0;
    const bw =
      set.bodyweight_kg && Number(set.bodyweight_kg) > 0
        ? Number(set.bodyweight_kg)
        : fallbackBodyweightKg && fallbackBodyweightKg > 0
          ? fallbackBodyweightKg
          : 0;
    const multiplier = resolveBwMultiplier(exercise);
    const effectiveLoad = bw * multiplier + weight;
    return Math.round(effectiveLoad * reps * 10) / 10;
  }

  return 0;
}

export function formatDurationSeconds(totalSeconds: number): string {
  const secs = Math.max(0, Math.round(totalSeconds));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  if (mins < 60) {
    return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
  }
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
}

export function formatSetChip(set: WorkoutSetMetrics, type: TrackingType): string {
  const w = Number(set.weight) || 0;
  const r = Number(set.reps) || 0;
  const d = Number(set.distance_km) || 0;
  const sp = Number(set.speed_kmh) || 0;
  const dur = Number(set.duration_seconds) || 0;

  switch (type) {
    case 'distance_speed': {
      const parts: string[] = [];
      if (d > 0) parts.push(`${formatDecimalCompact(d)}km`);
      if (sp > 0) parts.push(`${formatDecimalCompact(sp)}km/h`);
      if (dur > 0) parts.push(formatDurationSeconds(dur));
      return parts.length > 0 ? parts.join(' · ') : '0 km';
    }
    case 'duration':
      return formatDurationSeconds(dur);
    case 'reps_only':
      return `${r} reps`;
    case 'bodyweight_reps':
      return w > 0 ? `BW+${w}kg × ${r}` : `BW × ${r}`;
    case 'weighted_reps':
    default:
      return w > 0 ? `${w}kg × ${r}` : `BW × ${r}`;
  }
}

export function formatPRDisplayForType(
  pr: PersonalRecord,
  type: TrackingType
): string {
  switch (type) {
    case 'distance_speed': {
      if (pr.distance_km > 0 && pr.speed_kmh > 0) {
        return `${formatDecimalCompact(pr.distance_km)} km @ ${formatDecimalCompact(pr.speed_kmh)} km/h`;
      }
      if (pr.distance_km > 0) {
        return `${formatDecimalCompact(pr.distance_km)} km`;
      }
      if (pr.speed_kmh > 0) {
        return `${formatDecimalCompact(pr.speed_kmh)} km/h`;
      }
      return formatDurationSeconds(pr.duration_seconds);
    }
    case 'duration':
      return formatDurationSeconds(pr.duration_seconds);
    case 'reps_only':
      return `${pr.reps} reps`;
    case 'bodyweight_reps':
      return pr.weight > 0
        ? `BW+${pr.weight} kg × ${pr.reps} reps`
        : `BW × ${pr.reps} reps`;
    case 'weighted_reps':
    default:
      return pr.weight > 0
        ? `${pr.weight} kg × ${pr.reps} reps`
        : `BW × ${pr.reps} reps`;
  }
}

export function hasSetDataForType(
  set: WorkoutSetMetrics,
  type: TrackingType
): boolean {
  const w = Number(set.weight) || 0;
  const r = Number(set.reps) || 0;
  const d = Number(set.distance_km) || 0;
  const sp = Number(set.speed_kmh) || 0;
  const dur = Number(set.duration_seconds) || 0;

  switch (type) {
    case 'distance_speed':
      return d > 0 || sp > 0 || dur > 0;
    case 'duration':
      return dur > 0;
    case 'reps_only':
      return r > 0;
    case 'bodyweight_reps':
    case 'weighted_reps':
    default:
      return w > 0 || r > 0;
  }
}

export function isBetterRecordForType(
  candidate: WorkoutSetMetrics,
  basePr: PersonalRecord | null,
  type: TrackingType
): boolean {
  if (!hasSetDataForType(candidate, type)) return false;
  if (!basePr) return true;

  const w = Number(candidate.weight) || 0;
  const r = Number(candidate.reps) || 0;
  const d = Number(candidate.distance_km) || 0;
  const sp = Number(candidate.speed_kmh) || 0;
  const dur = Number(candidate.duration_seconds) || 0;

  switch (type) {
    case 'distance_speed': {
      if (d > 0 && basePr.distance_km > 0) {
        if (d > basePr.distance_km) return true;
        if (d === basePr.distance_km && sp > basePr.speed_kmh) return true;
        return false;
      }
      if (d > 0 && basePr.distance_km === 0) return true;
      if (d === 0 && basePr.distance_km > 0) return false;
      if (sp !== basePr.speed_kmh) return sp > basePr.speed_kmh;
      return dur > basePr.duration_seconds;
    }
    case 'duration':
      return dur > basePr.duration_seconds;
    case 'reps_only':
      return r > basePr.reps;
    case 'bodyweight_reps':
    case 'weighted_reps':
    default: {
      if (w > 0 && basePr.weight > 0) {
        if (w > basePr.weight) return true;
        if (w === basePr.weight && r > basePr.reps) return true;
        return false;
      }
      if (w > 0 && basePr.weight === 0) return true;
      if (w === 0 && basePr.weight > 0) return false;
      return r > basePr.reps;
    }
  }
}
