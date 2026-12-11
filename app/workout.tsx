import { cacheData, getCachedData } from '@/lib/cache';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet, Text,
  TextInput,
  View
} from 'react-native';
import { supabase } from '../lib/supabase';
import {
  CardioField,
  PersonalRecord,
  TrackingType,
  WorkoutSetMetrics,
  formatDecimalCompact,
  formatDurationSeconds,
  formatMinutesAsClock,
  formatPRDisplayForType,
  getExerciseEmoji,
  getSetVolumeKg,
  hasSetDataForType,
  isBetterRecordForType,
  isMissingColumnError,
  parseClockOrMinutesToMinutes,
  recomputeCardioFields,
  resolveBwMultiplier,
  resolveTrackingType,
} from '../lib/exerciseMetrics';

type Exercise = {
  id: string;
  name: string;
  category: string;
  target?: string;
  muscle_group?: string;
  equipment?: string;
  tracking_type?: TrackingType;
  bw_multiplier?: number;
};

type SetEntry = {
  set_number: number;
  weight: string;
  reps: string;
  distance: string;
  speed: string;
  duration: string;
  cardioEditedFields?: CardioField[];
  cardioAutoField?: CardioField | null;
  bodyweightKg?: number | null;
  legacyNote?: string;
  logged: boolean;
  loggedAt?: string;
  prevWeight?: string;
  prevReps?: string;
  prevDistance?: string;
  prevSpeed?: string;
  prevDuration?: string;
};

type SelectedExercise = {
  exercise: Exercise;
  sets: SetEntry[];
  pr: PersonalRecord | null;
};

const createEmptySet = (setNumber: number): SetEntry => ({
  set_number: setNumber,
  weight: '',
  reps: '',
  distance: '',
  speed: '',
  duration: '',
  logged: false,
});

const setEntryToMetrics = (
  s: SetEntry,
  type: TrackingType,
  fallbackBwKg?: number | null
): WorkoutSetMetrics => {
  const parseDec = (v: string) => parseFloat(String(v || '').replace(',', '.')) || 0;
  const w = parseDec(s.weight);
  const r = parseInt(s.reps, 10) || 0;
  const d = parseDec(s.distance);
  const sp = parseDec(s.speed);
  const duration_seconds =
    type === 'distance_speed'
      ? Math.round(parseClockOrMinutesToMinutes(s.duration) * 60)
      : type === 'duration'
        ? Math.round(parseDec(s.duration))
        : 0;

  return {
    weight: type === 'weighted_reps' || type === 'bodyweight_reps' ? w : 0,
    reps: type === 'weighted_reps' || type === 'bodyweight_reps' || type === 'reps_only' ? r : 0,
    distance_km: type === 'distance_speed' ? d : 0,
    speed_kmh: type === 'distance_speed' ? sp : 0,
    duration_seconds,
    bodyweight_kg:
      type === 'bodyweight_reps' ? (s.bodyweightKg ?? fallbackBwKg ?? null) : null,
  };
};

const buildWorkoutSetRow = (
  se: SelectedExercise,
  s: SetEntry,
  exIdx: number,
  wId: string,
  uid: string,
  fallbackBwKg: number | null
) => {
  const type = resolveTrackingType(se.exercise);
  const m = setEntryToMetrics(s, type, fallbackBwKg);
  return {
    workout_id: wId,
    exercise_id: se.exercise.id,
    user_id: uid,
    set_number: s.set_number,
    weight: m.weight ?? 0,
    reps: m.reps ?? 0,
    distance_km: m.distance_km ?? 0,
    speed_kmh: m.speed_kmh ?? 0,
    duration_seconds: m.duration_seconds ?? 0,
    bodyweight_kg: m.bodyweight_kg ?? null,
    exercise_order: exIdx,
  };
};

const insertWorkoutSetsResilient = async (rows: any[]) => {
  const { error } = await supabase.from('workout_sets').insert(rows);
  if (error && isMissingColumnError(error)) {
    const needsExtendedColumns = rows.some(
      (r) => (r.distance_km || 0) > 0 || (r.speed_kmh || 0) > 0 || (r.duration_seconds || 0) > 0
    );
    if (needsExtendedColumns) {
      return {
        error: new Error(
          'Database migration required to save cardio or timed sets. Run supabase_exercise_types_migration.sql in your Supabase SQL Editor.'
        ),
      };
    }

    const legacyRows = rows.map(
      ({ workout_id, exercise_id, user_id, set_number, weight, reps, exercise_order }) => ({
        workout_id,
        exercise_id,
        user_id,
        set_number,
        weight,
        reps,
        exercise_order,
      })
    );
    return supabase.from('workout_sets').insert(legacyRows);
  }
  return { error };
};

const fetchExercisePR = async (
  exercise: Exercise,
  uid: string,
  excludeWorkoutId?: string | null
): Promise<PersonalRecord | null> => {
  try {
    const type = resolveTrackingType(exercise);
    const { data: matchingExercises } = await supabase
      .from('exercises')
      .select('id')
      .ilike('name', exercise.name.trim());

    const exIds = matchingExercises && matchingExercises.length > 0
      ? matchingExercises.map(e => e.id)
      : [exercise.id];
    if (!exIds.includes(exercise.id)) {
      exIds.push(exercise.id);
    }

    let query = supabase
      .from('workout_sets')
      .select('*')
      .eq('user_id', uid)
      .in('exercise_id', exIds);

    if (excludeWorkoutId) {
      query = query.neq('workout_id', excludeWorkoutId);
    }

    const { data: allSets, error } = await query;

    if (error) {
      console.error('Error fetching PR:', error.message);
      return null;
    }

    let best: PersonalRecord | null = null;
    for (const row of allSets || []) {
      const candidate: PersonalRecord = {
        weight: Number(row.weight) || 0,
        reps: Number(row.reps) || 0,
        distance_km: Number(row.distance_km) || 0,
        speed_kmh: Number(row.speed_kmh) || 0,
        duration_seconds: Number(row.duration_seconds) || 0,
      };
      if (isBetterRecordForType(candidate, best, type)) {
        best = candidate;
      }
    }
    return best;
  } catch (err: any) {
    console.error('Failed to fetch exercise PR:', err);
    return null;
  }
};

const STANDARD_WEIGHTS = ['0', '2.5', '5', '7.5', '10', '12.5', '15', '17.5', '20', '22.5', '25', '30', '35', '40', '45', '50', '60', '70', '80', '90', '100', '120', '140', '160', '180', '200'];
const STANDARD_DURATIONS = ['15', '30', '45', '60', '90', '120', '150', '180', '240', '300'];

const DEFAULT_GYM: string[] = [
  'Bench Press', 'Squat', 'Deadlift', 'Overhead Press',
  'Barbell Row', 'Lat Pulldown', 'Leg Press', 'Bicep Curl',
  'Tricep Pushdown', 'Cable Fly',
];

const DEFAULT_CALISTHENICS: string[] = [
  'Push-ups', 'Pull-ups', 'Dips', 'Chin-ups',
  'Bodyweight Squat', 'Lunges', 'Plank', 'Burpees',
  'Mountain Climbers', 'Hanging Leg Raise',
];

const CATEGORIES = ['All', 'chest', 'back', 'upper legs', 'waist', 'shoulders', 'cardio', 'upper arms', 'lower legs', 'lower arms', 'neck', 'Gym', 'Calisthenics'];

export default function WorkoutScreen() {
  const router = useRouter();
  const params = useLocalSearchParams();
  const [selectedCategory, setSelectedCategory] = useState('All');

  const [workoutDate, setWorkoutDate] = useState<Date>(new Date());
  const [showDatePicker, setShowDatePicker] = useState(false);

  const [availableExercises, setAvailableExercises] = useState<Exercise[]>([]);
  const [selectedExercises, setSelectedExercises] = useState<SelectedExercise[]>([]);
  const [showExerciseModal, setShowExerciseModal] = useState(false);
  const [exerciseSearchQuery, setExerciseSearchQuery] = useState('');
  const [pickerMode, setPickerMode] = useState<'weight' | 'duration' | null>(null);
  const [pickerTarget, setPickerTarget] = useState<{ exIdx: number; setIdx: number } | null>(null);
  const [userBodyweightKg, setUserBodyweightKg] = useState<number | null>(null);

  const [isLoading, setIsLoading] = useState(false);
  const [userId, setUserId] = useState<string | null>(null);
  const [workoutId, setWorkoutId] = useState<string | null>(null);
  const editWorkoutId = params.editWorkoutId as string | undefined;
  const routineId = params.routineId as string | undefined;

  const [summaryData, setSummaryData] = useState<{
    duration: string;
    totalSets: number;
    totalVolume: number;
    totalReps: number;
    totalDistanceKm: number;
    totalDurationSec: number;
    exerciseCount: number;
    newPRs: string[];
    startTime: string;
    exercises: Array<{
      name: string;
      trackingType: TrackingType;
      sets: Array<{
        set_number: number;
        weight: number;
        reps: number;
        distance_km: number;
        speed_kmh: number;
        duration_seconds: number;
        loggedAt?: string;
      }>;
    }>;
  } | null>(null);
  const [isFinished, setIsFinished] = useState(false);

  const fetchLatestBodyweight = async (uid: string): Promise<number | null> => {
    try {
      const { data } = await supabase
        .from('weight_logs')
        .select('weight')
        .eq('user_id', uid)
        .order('logged_at', { ascending: false })
        .limit(1);
      if (data && data.length > 0 && Number(data[0].weight) > 0) {
        const bw = Number(data[0].weight);
        setUserBodyweightKg(bw);
        return bw;
      }
    } catch (e) {
      console.error('Failed to fetch bodyweight:', e);
    }
    return null;
  };

  useEffect(() => {
    const init = async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        setUserId(user.id);
        fetchLatestBodyweight(user.id);
        if (!editWorkoutId) {
          await startWorkoutSession(user.id);
        }
        await loadExercises(user.id);
      }
    };
    init();
  }, []);

  // Ensure exercises are refreshed if the user added one and came back
  useFocusEffect(
    useCallback(() => {
      if (userId) {
        loadExercises(userId);
      }
    }, [userId])
  );

  // Hydrate state when editing an existing workout
  useEffect(() => {
    if (!editWorkoutId) return;
    const hydrateWorkout = async () => {
      setIsLoading(true);
      try {
        const { data: workoutData, error: workoutErr } = await supabase
          .from('workouts')
          .select('start_time')
          .eq('id', editWorkoutId)
          .single();
        if (!workoutErr && workoutData?.start_time) {
          setWorkoutDate(new Date(workoutData.start_time));
        }

        // Fetch workout_sets joined with exercise data
        const { data: sets, error } = await supabase
          .from('workout_sets')
          .select('*, exercises(*)')
          .eq('workout_id', editWorkoutId)
          .order('exercise_order', { ascending: true })
          .order('set_number', { ascending: true });

        if (error) throw error;
        if (!sets || sets.length === 0) return;

        // Group sets by exercise
        const exerciseMap = new Map<string, SelectedExercise>();
        for (const s of sets) {
          const ex: Exercise = s.exercises;
          if (!ex) continue;
          const type = resolveTrackingType(ex);
          const distNum = Number(s.distance_km) || 0;
          const speedNum = Number(s.speed_kmh) || 0;
          const durSec = Number(s.duration_seconds) || 0;
          const hasLegacyStrengthValues =
            (type === 'distance_speed' || type === 'duration') &&
            distNum === 0 &&
            speedNum === 0 &&
            durSec === 0 &&
            ((Number(s.weight) || 0) > 0 || (Number(s.reps) || 0) > 0);

          if (!exerciseMap.has(ex.id)) {
            exerciseMap.set(ex.id, { exercise: ex, sets: [], pr: null });
          }

          let cardioEditedFields: CardioField[] | undefined;
          if (type === 'distance_speed') {
            if (distNum > 0 && speedNum > 0) cardioEditedFields = ['distance', 'speed'];
            else if (distNum > 0 && durSec > 0) cardioEditedFields = ['distance', 'duration'];
            else if (speedNum > 0 && durSec > 0) cardioEditedFields = ['speed', 'duration'];
          }

          exerciseMap.get(ex.id)!.sets.push({
            set_number: s.set_number,
            weight: s.weight != null && Number(s.weight) > 0 ? String(s.weight) : (type === 'weighted_reps' ? String(s.weight ?? '') : ''),
            reps: s.reps != null && Number(s.reps) > 0 ? String(s.reps) : '',
            distance: formatDecimalCompact(distNum),
            speed: formatDecimalCompact(speedNum),
            duration:
              type === 'distance_speed'
                ? formatMinutesAsClock(durSec / 60)
                : durSec > 0
                  ? String(durSec)
                  : '',
            cardioEditedFields,
            bodyweightKg: s.bodyweight_kg != null ? Number(s.bodyweight_kg) : null,
            legacyNote: hasLegacyStrengthValues ? `Old log: ${s.weight ?? 0} / ${s.reps ?? 0}` : undefined,
            logged: !hasLegacyStrengthValues,
            loggedAt: s.created_at,
          });
        }

        const uid = userId || (await supabase.auth.getUser()).data.user?.id;
        const exerciseList = Array.from(exerciseMap.values());
        if (uid) {
          for (const item of exerciseList) {
            item.pr = await fetchExercisePR(item.exercise, uid, editWorkoutId);
          }
        }
        setSelectedExercises(exerciseList);
        setWorkoutId(editWorkoutId);
      } catch (err: any) {
        Alert.alert('Error', err.message || 'Failed to load workout for editing.');
      } finally {
        setIsLoading(false);
      }
    };
    hydrateWorkout();
  }, [editWorkoutId]);

  // Load routine if specified
  useEffect(() => {
    if (!routineId || !userId) return;
    const hydrateRoutine = async () => {
      setIsLoading(true);
      try {
        const { data: routineExercises, error: reErr } = await supabase
          .from('routine_exercises')
          .select('*, exercises(*)')
          .eq('routine_id', routineId)
          .order('order_index', { ascending: true });

        if (reErr) throw reErr;
        if (!routineExercises || routineExercises.length === 0) return;

        const mapped: SelectedExercise[] = [];
        const uid = userId || (await supabase.auth.getUser()).data.user?.id;
        
        for (const re of routineExercises) {
          const ex: Exercise = re.exercises;
          
          // Match all exercise IDs with the same name to prevent missing history
          const { data: matchingExercises } = await supabase
            .from('exercises')
            .select('id')
            .ilike('name', ex.name.trim());
          const exIds = matchingExercises && matchingExercises.length > 0
            ? matchingExercises.map(e => e.id)
            : [ex.id];
          if (!exIds.includes(ex.id)) exIds.push(ex.id);

          // Fetch historical sets
          const { data: recentSets } = await supabase
            .from('workout_sets')
            .select('*')
            .eq('user_id', uid)
            .in('exercise_id', exIds)
            .order('id', { ascending: false })
            .limit(15);
            
          const exType = resolveTrackingType(ex);
          let historicalSets: SetEntry[] = [createEmptySet(1)];
          
          if (recentSets && recentSets.length > 0) {
            const latestWorkoutId = recentSets[0].workout_id;
            const setsForLatestWorkout = recentSets.filter(s => s.workout_id === latestWorkoutId).reverse();
            
            if (setsForLatestWorkout.length > 0) {
              historicalSets = setsForLatestWorkout.map((s, i) => ({
                ...createEmptySet(i + 1),
                prevWeight: s.weight ? String(s.weight) : '',
                prevReps: s.reps ? String(s.reps) : '',
                prevDistance: formatDecimalCompact(Number(s.distance_km) || 0),
                prevSpeed: formatDecimalCompact(Number(s.speed_kmh) || 0),
                prevDuration:
                  exType === 'distance_speed'
                    ? formatMinutesAsClock((Number(s.duration_seconds) || 0) / 60)
                    : Number(s.duration_seconds) > 0
                      ? String(s.duration_seconds)
                      : '',
              }));
            }
          }
          
          const pr = uid ? await fetchExercisePR(ex, uid) : null;
          mapped.push({ exercise: ex, sets: historicalSets, pr });
        }
        
        setSelectedExercises(mapped);
      } catch (err: any) {
        Alert.alert('Error', err.message || 'Failed to load routine.');
      } finally {
        setIsLoading(false);
      }
    };
    hydrateRoutine();
  }, [routineId, userId]);



  const startWorkoutSession = async (uid: string) => {
    try {
      const { data: workout, error } = await supabase
        .from('workouts')
        .insert({ user_id: uid })
        .select('*')
        .single();

      if (error || !workout) throw error || new Error('Failed to create workout');
      setWorkoutId(workout.id);
    } catch (err: any) {
      Alert.alert('Error', err.message || 'Failed to start workout session.');
    }
  };

  const loadExercises = async (uid: string) => {
    try {
      const cacheKey = `exercises_library_data_v3_${uid}_all`;
      const cached = await getCachedData<Exercise[]>(cacheKey);
      if (cached) {
        setAvailableExercises(cached);
      }

      let allData: Exercise[] = [];
      let from = 0;
      const step = 1000;
      let fetchMore = true;

      while (fetchMore) {
        const { data, error } = await supabase
          .from('exercises')
          .select('*')
          .or(`user_id.eq.${uid},user_id.is.null`)
          .order('name', { ascending: true })
          .range(from, from + step - 1);

        if (error) throw error;

        if (data && data.length > 0) {
          allData = [...allData, ...data];
          if (data.length < step) {
            fetchMore = false;
          } else {
            from += step;
          }
        } else {
          fetchMore = false;
        }
      }
      if (allData.length === 0) {
        const rowsGym = DEFAULT_GYM.map(name => ({
          user_id: uid,
          name,
          category: 'Gym',
          tracking_type: resolveTrackingType({ name, category: 'Gym' }),
          bw_multiplier: resolveBwMultiplier({ name, category: 'Gym' }),
        }));
        const rowsCali = DEFAULT_CALISTHENICS.map(name => ({
          user_id: uid,
          name,
          category: 'Calisthenics',
          tracking_type: resolveTrackingType({ name, category: 'Calisthenics' }),
          bw_multiplier: resolveBwMultiplier({ name, category: 'Calisthenics' }),
        }));
        const rows = [...rowsGym, ...rowsCali];
        let { data: inserted, error: seedErr } = await supabase.from('exercises').insert(rows).select('*');
        if (seedErr && isMissingColumnError(seedErr)) {
          const legacyRows = rows.map(({ user_id, name, category }) => ({ user_id, name, category }));
          const fallback = await supabase.from('exercises').insert(legacyRows).select('*');
          inserted = fallback.data;
        }
        
        // Deduplicate inserted just in case
        const uniqueMap = new Map<string, Exercise>();
        for (const e of (inserted || [])) {
          const key = e.name.toLowerCase().trim();
          if (!uniqueMap.has(key) || (e.category === 'Gym' || e.category === 'Calisthenics')) {
            uniqueMap.set(key, e);
          }
        }
        const uniqueInserted = Array.from(uniqueMap.values());
        
        setAvailableExercises(uniqueInserted);
        await cacheData(cacheKey, uniqueInserted);
      } else {
        const uniqueMap = new Map<string, Exercise>();
        for (const e of allData) {
          const key = e.name.toLowerCase().trim();
          if (!uniqueMap.has(key) || (e.category === 'Gym' || e.category === 'Calisthenics')) {
            uniqueMap.set(key, e);
          }
        }
        const uniqueAllData = Array.from(uniqueMap.values());

        setAvailableExercises(uniqueAllData);
        await cacheData(cacheKey, uniqueAllData);
      }
    } catch (err: any) {
      console.error('Error loading exercises:', err.message);
    }
  };

  const handleSelectExerciseToAdd = async (ex: Exercise) => {
    setShowExerciseModal(false);
    const uid = userId || (await supabase.auth.getUser()).data.user?.id;
    if (!uid) return;

    // Check if already added
    if (selectedExercises.some(se => se.exercise.id === ex.id)) {
      Alert.alert('Already Added', `${ex.name} is already in your session.`);
      return;
    }

    setIsLoading(true);
    try {
      // Fetch historical PR for this exercise
      const pr = await fetchExercisePR(ex, uid);
      const exType = resolveTrackingType(ex);

      const initialSets: SetEntry[] =
        exType === 'distance_speed'
          ? [createEmptySet(1)]
          : [createEmptySet(1), createEmptySet(2)];

      setSelectedExercises(prev => [...prev, {
        exercise: ex,
        sets: initialSets,
        pr
      }]);
    } catch (err: any) {
      Alert.alert('Error', 'Could not add exercise.');
    } finally {
      setIsLoading(false);
    }
  };

  const updateSet = (
    exerciseIdx: number,
    setIdx: number,
    field: 'weight' | 'reps' | 'distance' | 'speed' | 'duration',
    value: string
  ) => {
    setSelectedExercises(prev => {
      const next = [...prev];
      const sets = [...next[exerciseIdx].sets];
      sets[setIdx] = { ...sets[setIdx], [field]: value };
      next[exerciseIdx] = { ...next[exerciseIdx], sets };
      return next;
    });
  };

  const updateCardioSet = (exerciseIdx: number, setIdx: number, field: CardioField, value: string) => {
    setSelectedExercises(prev => {
      const next = [...prev];
      const sets = [...next[exerciseIdx].sets];
      const current = sets[setIdx];
      const result = recomputeCardioFields(
        { distance: current.distance, speed: current.speed, duration: current.duration },
        field,
        value,
        current.cardioEditedFields || []
      );
      sets[setIdx] = {
        ...current,
        distance: result.distance,
        speed: result.speed,
        duration: result.duration,
        cardioEditedFields: result.editedFields,
        cardioAutoField: result.autoField,
      };
      next[exerciseIdx] = { ...next[exerciseIdx], sets };
      return next;
    });
  };

  const addSet = (exerciseIdx: number) => {
    setSelectedExercises(prev => {
      const next = [...prev];
      const sets = [...next[exerciseIdx].sets];
      sets.push(createEmptySet(sets.length + 1));
      next[exerciseIdx] = { ...next[exerciseIdx], sets };
      return next;
    });
  };

  const removeSet = (exerciseIdx: number, setIdx: number) => {
    setSelectedExercises(prev => {
      const next = [...prev];
      const sets = next[exerciseIdx].sets.filter((_, i) => i !== setIdx);
      const renumbered = sets.map((s, i) => ({ ...s, set_number: i + 1 }));
      next[exerciseIdx] = { ...next[exerciseIdx], sets: renumbered };
      return next;
    });
  };

  const removeExerciseFromSession = (exerciseIdx: number) => {
    setSelectedExercises(prev => prev.filter((_, i) => i !== exerciseIdx));
  };

  const logSet = (exerciseIdx: number, setIdx: number) => {
    const se = selectedExercises[exerciseIdx];
    const type = resolveTrackingType(se.exercise);
    const set = se.sets[setIdx];
    const metrics = setEntryToMetrics(set, type, userBodyweightKg);
    if (!hasSetDataForType(metrics, type)) {
      const missingMsg =
        type === 'distance_speed'
          ? 'Please enter at least 2 values (distance, speed, or time) before logging.'
          : type === 'duration'
            ? 'Please enter a duration in seconds before logging.'
            : type === 'reps_only'
              ? 'Please enter the number of reps before logging this set.'
              : 'Please enter weight or reps before logging this set.';
      Alert.alert('Missing Data', missingMsg);
      return;
    }
    setSelectedExercises(prev => {
      const next = [...prev];
      const sets = [...next[exerciseIdx].sets];
      sets[setIdx] = {
        ...sets[setIdx],
        bodyweightKg: type === 'bodyweight_reps' ? (sets[setIdx].bodyweightKg ?? userBodyweightKg) : sets[setIdx].bodyweightKg,
        logged: true,
        loggedAt: new Date().toISOString(),
      };
      next[exerciseIdx] = { ...next[exerciseIdx], sets };
      return next;
    });
  };

  const saveAndExit = async () => {
    if (!workoutId || !userId) {
      router.back();
      return;
    }

    const setsToSave: any[] = [];
    for (let exIdx = 0; exIdx < selectedExercises.length; exIdx++) {
      const se = selectedExercises[exIdx];
      const type = resolveTrackingType(se.exercise);
      for (const s of se.sets) {
        const metrics = setEntryToMetrics(s, type, userBodyweightKg);
        if (s.logged && hasSetDataForType(metrics, type)) {
          setsToSave.push(buildWorkoutSetRow(se, s, exIdx, workoutId, userId, userBodyweightKg));
        }
      }
    }

    if (setsToSave.length === 0) {
      await supabase.from('workout_sets').delete().eq('workout_id', workoutId);
      await supabase.from('workouts').delete().eq('id', workoutId);
      router.back();
      return;
    }

    setIsLoading(true);
    try {
      if (editWorkoutId) {
        // EDIT MODE: delete-and-reinsert to avoid duplicating existing sets
        const { error: deleteErr } = await supabase
          .from('workout_sets')
          .delete()
          .eq('workout_id', editWorkoutId);
        if (deleteErr) throw deleteErr;
      }

      const { error: insertErr } = await insertWorkoutSetsResilient(setsToSave);
      if (insertErr) throw insertErr;
      
      const updatePayload: any = { start_time: workoutDate.toISOString() };
      if (!editWorkoutId) {
        updatePayload.end_time = new Date().toISOString();
      }
      
      const { error: updateErr } = await supabase.from('workouts').update(updatePayload).eq('id', workoutId);
      if (updateErr) throw updateErr;
      router.back();
    } catch (err: any) {
      Alert.alert('Error', err.message || 'Failed to save workout.');
    } finally {
      setIsLoading(false);
    }
  };

  const finishWorkout = async () => {
    if (!workoutId || !userId) return;
    if (selectedExercises.length === 0) {
      Alert.alert('Empty Session', 'Please add at least one exercise and log some sets.');
      return;
    }

    setIsLoading(true);
    try {
      const allSets: any[] = [];
      for (let exIdx = 0; exIdx < selectedExercises.length; exIdx++) {
        const se = selectedExercises[exIdx];
        const type = resolveTrackingType(se.exercise);
        for (const s of se.sets) {
          const metrics = setEntryToMetrics(s, type, userBodyweightKg);
          if (hasSetDataForType(metrics, type)) {
            allSets.push(buildWorkoutSetRow(se, s, exIdx, workoutId, userId, userBodyweightKg));
          }
        }
      }

      if (allSets.length === 0) {
        Alert.alert('No Sets Logged', 'Please log your set metrics before finishing.');
        setIsLoading(false);
        return;
      }

      if (editWorkoutId) {
        // EDIT MODE: delete-and-reinsert to avoid orphaned sets
        const { error: deleteErr } = await supabase
          .from('workout_sets')
          .delete()
          .eq('workout_id', editWorkoutId);
        if (deleteErr) throw deleteErr;

        const { error: insertErr } = await insertWorkoutSetsResilient(allSets);
        if (insertErr) throw insertErr;

        await supabase
          .from('workouts')
          .update({ start_time: workoutDate.toISOString(), end_time: new Date().toISOString() })
          .eq('id', editWorkoutId);

        router.back();
        return;
      }

      // NEW WORKOUT MODE
      const { error } = await insertWorkoutSetsResilient(allSets);
      if (error) throw error;

      const { error: updateErr } = await supabase
        .from('workouts')
        .update({ start_time: workoutDate.toISOString(), end_time: new Date().toISOString() })
        .eq('id', workoutId);
      if (updateErr) throw updateErr;

      // Compute new PRs & aggregated totals across all tracking types
      const newPRs: string[] = [];
      let totalVolume = 0;
      let totalReps = 0;
      let totalDistanceKm = 0;
      let totalDurationSec = 0;

      const exerciseBreakdown = selectedExercises.map(se => {
        const type = resolveTrackingType(se.exercise);
        let bestInWorkout: PersonalRecord | null = null;
        const validSets: Array<{
          set_number: number;
          weight: number;
          reps: number;
          distance_km: number;
          speed_kmh: number;
          duration_seconds: number;
          loggedAt?: string;
        }> = [];

        for (const s of se.sets) {
          const m = setEntryToMetrics(s, type, userBodyweightKg);
          if (!hasSetDataForType(m, type)) continue;

          totalVolume += getSetVolumeKg(m, se.exercise, userBodyweightKg);
          totalReps += Number(m.reps) || 0;
          totalDistanceKm += Number(m.distance_km) || 0;
          totalDurationSec += Number(m.duration_seconds) || 0;

          const candidate: PersonalRecord = {
            weight: Number(m.weight) || 0,
            reps: Number(m.reps) || 0,
            distance_km: Number(m.distance_km) || 0,
            speed_kmh: Number(m.speed_kmh) || 0,
            duration_seconds: Number(m.duration_seconds) || 0,
          };

          if (!bestInWorkout || isBetterRecordForType(candidate, bestInWorkout, type)) {
            bestInWorkout = candidate;
          }

          validSets.push({
            set_number: s.set_number,
            weight: candidate.weight,
            reps: candidate.reps,
            distance_km: candidate.distance_km,
            speed_kmh: candidate.speed_kmh,
            duration_seconds: candidate.duration_seconds,
            loggedAt: s.loggedAt,
          });
        }

        if (bestInWorkout && isBetterRecordForType(bestInWorkout, se.pr, type)) {
          const prDetail = formatPRDisplayForType(bestInWorkout, type);
          const prLabel = `${se.exercise.name} (${prDetail})`;
          if (!newPRs.includes(prLabel)) {
            newPRs.push(prLabel);
          }
        }

        return {
          name: se.exercise.name,
          trackingType: type,
          sets: validSets,
        };
      }).filter(e => e.sets.length > 0);

      const uniqueExercises = new Set(allSets.map(s => s.exercise_id));

      setSummaryData({
        duration: '--',
        totalSets: allSets.length,
        totalVolume: Math.round(totalVolume),
        totalReps,
        totalDistanceKm: Number(totalDistanceKm.toFixed(2)),
        totalDurationSec,
        exerciseCount: uniqueExercises.size,
        newPRs,
        startTime: new Date().toISOString(),
        exercises: exerciseBreakdown,
      });
      setIsFinished(true);
    } catch (err: any) {
      Alert.alert('Error', err.message || 'Failed to save workout session.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleCancelWorkout = () => {
    Alert.alert(
      "Cancel Workout?",
      "Are you sure? All unsaved progress will be lost.",
      [
        { text: "Resume", style: "cancel" },
        {
          text: "Discard",
          style: "destructive",
          onPress: async () => {
            if (!editWorkoutId && workoutId) {
              // Only delete the session row if it was freshly created (not editing)
              await supabase.from('workout_sets').delete().eq('workout_id', workoutId);
              await supabase.from('workouts').delete().eq('id', workoutId);
            }
            router.back();
          }
        }
      ]
    );
  };

  const handleClose = useCallback(() => {
    Alert.alert(
      'Exit Workout?',
      'What would you like to do?',
      [
        { text: 'Keep Training', style: 'cancel' },
        { text: 'Save & Exit', onPress: saveAndExit },
        {
          text: 'Discard', style: 'destructive', onPress: async () => {
            if (!editWorkoutId && workoutId) {
              await supabase.from('workout_sets').delete().eq('workout_id', workoutId);
              await supabase.from('workouts').delete().eq('id', workoutId);
            }
            router.back();
          },
        },
      ]
    );
  }, [workoutId, editWorkoutId, saveAndExit, router]);

  // Intercept Android hardware back button
  // If workout is already saved (summary showing) → go home directly, no dialog.
  // If still in progress → show the exit dialog.
  useEffect(() => {
    const backHandler = BackHandler.addEventListener('hardwareBackPress', () => {
      if (isFinished) {
        router.back();
      } else {
        handleClose();
      }
      return true;
    });
    return () => backHandler.remove();
  }, [handleClose, isFinished, router]);

  const formatTimer = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  const formatLogTime = (iso: string): string => {
    const d = new Date(iso);
    const h = d.getHours();
    const m = d.getMinutes().toString().padStart(2, '0');
    const ampm = h >= 12 ? 'PM' : 'AM';
    const hour12 = h > 12 ? h - 12 : h === 0 ? 12 : h;
    return `${hour12}:${m} ${ampm}`;
  };

  const filteredAvailableExercises = useMemo(() => {
    const normalizedSearch = exerciseSearchQuery.toLowerCase().replace(/[\s-]/g, '');

    return availableExercises.filter(ex => {
      const normalizedName = ex.name.toLowerCase().replace(/[\s-]/g, '');
      if (!normalizedName.includes(normalizedSearch)) return false;
      
      if (selectedCategory === 'All') return true;
      if (selectedCategory === 'Calisthenics') return ex.equipment === 'body weight' || ex.category === 'Calisthenics';
      if (selectedCategory === 'Gym') return (ex.equipment && ex.equipment !== 'body weight') || ex.category === 'Gym';
      return ex.category?.toLowerCase() === selectedCategory.toLowerCase();
    });
  }, [availableExercises, exerciseSearchQuery, selectedCategory]);

  const pastDates = useMemo(() => {
    const dates = [];
    const today = new Date();
    for (let i = 0; i < 90; i++) {
      const d = new Date(today);
      d.setDate(today.getDate() - i);
      dates.push(d);
    }
    return dates;
  }, []);

  const formatDateDisplay = (d: Date) => {
    const today = new Date();
    const diff = today.getTime() - d.getTime();
    const days = Math.floor(diff / 86400000);
    if (days === 0 && today.getDate() === d.getDate()) return 'Today';
    if (days === 1 || (days === 0 && today.getDate() !== d.getDate())) return 'Yesterday';
    return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
  };

  if (isFinished && summaryData) {
    return (
      <View style={styles.container}>
        <ScrollView contentContainerStyle={styles.summaryContainer} showsVerticalScrollIndicator={false}>
          <Text style={styles.summaryEmoji}>🎉</Text>
          <Text style={styles.summaryTitle}>Workout Complete!</Text>
          <Text style={styles.summarySubtitle}>Started at {formatLogTime(summaryData.startTime)}</Text>

          <View style={styles.summaryStatsRow}>
            <View style={styles.summaryStat}>
              <Text style={styles.summaryStatValue}>{summaryData.duration}</Text>
              <Text style={styles.summaryStatLabel}>Duration</Text>
            </View>
            <View style={styles.summaryStat}>
              <Text style={styles.summaryStatValue}>{summaryData.exerciseCount}</Text>
              <Text style={styles.summaryStatLabel}>Exercises</Text>
            </View>
          </View>

          <View style={styles.summaryStatsRow}>
            <View style={styles.summaryStat}>
              <Text style={styles.summaryStatValue}>{summaryData.totalSets}</Text>
              <Text style={styles.summaryStatLabel}>Total Sets</Text>
            </View>
            <View style={styles.summaryStat}>
              <Text style={styles.summaryStatValue}>
                {summaryData.totalVolume > 0
                  ? `${summaryData.totalVolume.toLocaleString()} kg`
                  : summaryData.totalDistanceKm > 0
                    ? `${summaryData.totalDistanceKm} km`
                    : summaryData.totalDurationSec > 0
                      ? formatDurationSeconds(summaryData.totalDurationSec)
                      : `${summaryData.totalReps}`}
              </Text>
              <Text style={styles.summaryStatLabel}>
                {summaryData.totalVolume > 0
                  ? 'Total Volume'
                  : summaryData.totalDistanceKm > 0
                    ? 'Total Distance'
                    : summaryData.totalDurationSec > 0
                      ? 'Total Time'
                      : 'Total Reps'}
              </Text>
            </View>
          </View>

          {(summaryData.totalVolume > 0 && (summaryData.totalDistanceKm > 0 || summaryData.totalDurationSec > 0)) && (
            <View style={styles.summaryStatsRow}>
              {summaryData.totalDistanceKm > 0 && (
                <View style={styles.summaryStat}>
                  <Text style={styles.summaryStatValue}>{summaryData.totalDistanceKm} km</Text>
                  <Text style={styles.summaryStatLabel}>Total Distance</Text>
                </View>
              )}
              {summaryData.totalDurationSec > 0 && (
                <View style={styles.summaryStat}>
                  <Text style={styles.summaryStatValue}>{formatDurationSeconds(summaryData.totalDurationSec)}</Text>
                  <Text style={styles.summaryStatLabel}>Active Cardio / Timed</Text>
                </View>
              )}
            </View>
          )}

          {summaryData.newPRs.length > 0 && (
            <View style={styles.prSection}>
              <Text style={styles.prSectionTitle}>🏆 New Personal Records!</Text>
              {summaryData.newPRs.map((name, i) => (
                <View key={i} style={styles.prItem}>
                  <Text style={styles.prItemText}>{name}</Text>
                </View>
              ))}
            </View>
          )}

          {/* Per-Exercise Breakdown */}
          {summaryData.exercises.length > 0 && (
            <View style={styles.exercisesSection}>
              <Text style={styles.exercisesSectionTitle}>── Exercises Logged ──</Text>
              {summaryData.exercises.map((ex, exIdx) => (
                <View key={exIdx} style={styles.exerciseSummaryCard}>
                  <Text style={styles.exerciseSummaryName}>📌 {ex.name}</Text>
                  {ex.trackingType === 'distance_speed' ? (
                    <>
                      <View style={styles.exerciseSummaryHeaderRow}>
                        <Text style={[styles.exerciseSummaryHeaderCell, { flex: 0.45 }]}>SET</Text>
                        <Text style={[styles.exerciseSummaryHeaderCell, { flex: 1 }]}>DIST</Text>
                        <Text style={[styles.exerciseSummaryHeaderCell, { flex: 1 }]}>SPEED</Text>
                        <Text style={[styles.exerciseSummaryHeaderCell, { flex: 0.9 }]}>TIME</Text>
                      </View>
                      {ex.sets.map((s, sIdx) => (
                        <View key={sIdx} style={[styles.setDetailRow, sIdx % 2 === 0 && styles.setDetailRowAlt]}>
                          <Text style={[styles.setDetailCell, { flex: 0.45 }]}>{s.set_number}</Text>
                          <Text style={[styles.setDetailCell, { flex: 1 }]}>{formatDecimalCompact(s.distance_km) || '0'} km</Text>
                          <Text style={[styles.setDetailCell, { flex: 1 }]}>{formatDecimalCompact(s.speed_kmh) || '0'} km/h</Text>
                          <Text style={[styles.setDetailCell, { flex: 0.9 }]}>{formatDurationSeconds(s.duration_seconds)}</Text>
                        </View>
                      ))}
                    </>
                  ) : ex.trackingType === 'duration' ? (
                    <>
                      <View style={styles.exerciseSummaryHeaderRow}>
                        <Text style={[styles.exerciseSummaryHeaderCell, { flex: 0.5 }]}>SET</Text>
                        <Text style={[styles.exerciseSummaryHeaderCell, { flex: 1.5 }]}>DURATION</Text>
                        <Text style={[styles.exerciseSummaryHeaderCell, { flex: 1 }]}>LOGGED</Text>
                      </View>
                      {ex.sets.map((s, sIdx) => (
                        <View key={sIdx} style={[styles.setDetailRow, sIdx % 2 === 0 && styles.setDetailRowAlt]}>
                          <Text style={[styles.setDetailCell, { flex: 0.5 }]}>{s.set_number}</Text>
                          <Text style={[styles.setDetailCell, { flex: 1.5 }]}>{formatDurationSeconds(s.duration_seconds)}</Text>
                          <Text style={[styles.setDetailCellMuted, { flex: 1 }]}>
                            {s.loggedAt ? formatLogTime(s.loggedAt) : '—'}
                          </Text>
                        </View>
                      ))}
                    </>
                  ) : ex.trackingType === 'reps_only' ? (
                    <>
                      <View style={styles.exerciseSummaryHeaderRow}>
                        <Text style={[styles.exerciseSummaryHeaderCell, { flex: 0.5 }]}>SET</Text>
                        <Text style={[styles.exerciseSummaryHeaderCell, { flex: 1.5 }]}>REPS</Text>
                        <Text style={[styles.exerciseSummaryHeaderCell, { flex: 1 }]}>TIME</Text>
                      </View>
                      {ex.sets.map((s, sIdx) => (
                        <View key={sIdx} style={[styles.setDetailRow, sIdx % 2 === 0 && styles.setDetailRowAlt]}>
                          <Text style={[styles.setDetailCell, { flex: 0.5 }]}>{s.set_number}</Text>
                          <Text style={[styles.setDetailCell, { flex: 1.5 }]}>{s.reps} reps</Text>
                          <Text style={[styles.setDetailCellMuted, { flex: 1 }]}>
                            {s.loggedAt ? formatLogTime(s.loggedAt) : '—'}
                          </Text>
                        </View>
                      ))}
                    </>
                  ) : (
                    <>
                      <View style={styles.exerciseSummaryHeaderRow}>
                        <Text style={[styles.exerciseSummaryHeaderCell, { flex: 0.5 }]}>SET</Text>
                        <Text style={[styles.exerciseSummaryHeaderCell, { flex: 1 }]}>WEIGHT</Text>
                        <Text style={[styles.exerciseSummaryHeaderCell, { flex: 0.8 }]}>REPS</Text>
                        <Text style={[styles.exerciseSummaryHeaderCell, { flex: 1 }]}>TIME</Text>
                      </View>
                      {ex.sets.map((s, sIdx) => (
                        <View key={sIdx} style={[styles.setDetailRow, sIdx % 2 === 0 && styles.setDetailRowAlt]}>
                          <Text style={[styles.setDetailCell, { flex: 0.5 }]}>{s.set_number}</Text>
                          <Text style={[styles.setDetailCell, { flex: 1 }]}>
                            {ex.trackingType === 'bodyweight_reps'
                              ? (s.weight > 0 ? `BW+${s.weight} kg` : 'BW')
                              : `${s.weight} kg`}
                          </Text>
                          <Text style={[styles.setDetailCell, { flex: 0.8 }]}>{s.reps}</Text>
                          <Text style={[styles.setDetailCellMuted, { flex: 1 }]}>
                            {s.loggedAt ? formatLogTime(s.loggedAt) : '—'}
                          </Text>
                        </View>
                      ))}
                    </>
                  )}
                </View>
              ))}
            </View>
          )}

          <Pressable
            style={({ pressed }) => pressed ? [styles.doneBtn, { opacity: 0.85 }] : styles.doneBtn}
            onPress={() => router.back()}
          >
            <Text style={styles.doneBtnText}>Return to House</Text>
          </Pressable>
        </ScrollView>
      </View>
    );
  }

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      {/* Top Bar */}
      <View className="flex-row justify-between items-center px-4 py-3 border-b border-[#1A1A1A]">
        <Pressable
          onPress={handleCancelWorkout}
          className="bg-red-500 px-4 py-2 rounded-full"
        >
          <Text className="text-white font-bold text-base">Cancel</Text>
        </Pressable>
        
        <Pressable onPress={() => setShowDatePicker(true)} className="items-center">
          <Text className="text-white font-semibold text-base">
            {editWorkoutId ? 'Edit Workout' : 'New Workout'}
          </Text>
          <Text className="text-[#39FF14] text-xs mt-1 font-bold">
            {formatDateDisplay(workoutDate)} ▾
          </Text>
        </Pressable>

        <Pressable
          onPress={finishWorkout}
          className="bg-[#39FF14] px-4 py-2 rounded-full"
        >
          <Text className="text-black font-bold text-base">Save</Text>
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        <View style={styles.sessionHeader}>
          <Text style={styles.categoryTitle}>Workout Session</Text>
          <Text style={styles.categorySub}>Log your sets, cardio distance/speed, or timed holds below</Text>
        </View>

        {selectedExercises.length === 0 && (
          <View style={styles.emptySessionBox}>
            <Text style={styles.emptySessionEmoji}>🏋️‍♂️</Text>
            <Text style={styles.emptySessionText}>
              No exercises added yet.{'\n'}Tap "+ Add Exercise" below to get started!
            </Text>
          </View>
        )}

        {selectedExercises.map((se, exIdx) => {
          const exType = resolveTrackingType(se.exercise);
          const bwMult = exType === 'bodyweight_reps' ? resolveBwMultiplier(se.exercise) : null;

          // Find best logged set in current session
          let bestLogged: PersonalRecord | null = null;
          for (const s of se.sets) {
            if (!s.logged) continue;
            const m = setEntryToMetrics(s, exType, userBodyweightKg);
            if (!hasSetDataForType(m, exType)) continue;
            const candidate: PersonalRecord = {
              weight: Number(m.weight) || 0,
              reps: Number(m.reps) || 0,
              distance_km: Number(m.distance_km) || 0,
              speed_kmh: Number(m.speed_kmh) || 0,
              duration_seconds: Number(m.duration_seconds) || 0,
            };
            if (!bestLogged || isBetterRecordForType(candidate, bestLogged, exType)) {
              bestLogged = candidate;
            }
          }

          const hasNewPR = bestLogged && isBetterRecordForType(bestLogged, se.pr, exType);
          const displayPR = hasNewPR ? bestLogged : se.pr;

          return (
            <View key={se.exercise.id} style={styles.exerciseCard}>
              {/* Card Header with PR and Delete */}
              <View style={styles.cardHeader}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.exerciseTitle}>{getExerciseEmoji(se.exercise)} {se.exercise.name}</Text>
                  {exType === 'bodyweight_reps' && bwMult !== null && (
                    <Text style={{ color: '#888888', fontSize: 11, marginBottom: 6 }}>
                      {userBodyweightKg
                        ? `BW factor ${bwMult}× (~${Number((userBodyweightKg * bwMult).toFixed(1))} kg of ${userBodyweightKg} kg BW)`
                        : `BW factor ${bwMult}× (log weight on Weight tab for BW volume)`}
                    </Text>
                  )}
                  {hasNewPR ? (
                    <View style={[styles.prBadge, styles.prBadgeNew]}>
                      <Text style={styles.prBadgeNewText}>
                        🏆 New PR: {formatPRDisplayForType(displayPR!, exType)}
                      </Text>
                    </View>
                  ) : displayPR ? (
                    <View style={styles.prBadge}>
                      <Text style={styles.prBadgeText}>
                        🏆 PR: {formatPRDisplayForType(displayPR, exType)}
                      </Text>
                    </View>
                  ) : (
                    <Text style={styles.noPrText}>No historical PR logged yet</Text>
                  )}
                </View>
                <Pressable onPress={() => removeExerciseFromSession(exIdx)} style={styles.removeExBtn}>
                  <Text style={styles.removeExText}>✕</Text>
                </Pressable>
              </View>

              {/* Set Table Headers */}
              {exType === 'distance_speed' ? (
                <>
                  <Text style={{ color: '#00FFFF', fontSize: 11, marginBottom: 8, opacity: 0.85 }}>
                    Enter any 2 (Distance, Speed, Time) — the 3rd auto-calculates
                  </Text>
                  <View style={styles.tableHeaderRow}>
                    <Text style={[styles.headerCell, { flex: 0.38 }]}>SET</Text>
                    <Text style={[styles.headerCell, { flex: 1 }]}>DIST{'\n'}(km)</Text>
                    <Text style={[styles.headerCell, { flex: 1 }]}>SPEED{'\n'}(km/h)</Text>
                    <Text style={[styles.headerCell, { flex: 1 }]}>TIME{'\n'}(m:ss)</Text>
                    <Text style={[styles.headerCell, { width: 46 }]}>LOG</Text>
                    <View style={{ width: 24 }} />
                  </View>
                </>
              ) : exType === 'duration' ? (
                <View style={styles.tableHeaderRow}>
                  <Text style={[styles.headerCell, { flex: 0.6 }]}>SET</Text>
                  <Text style={[styles.headerCell, { flex: 2.8 }]}>DURATION (SEC)</Text>
                  <Text style={[styles.headerCell, { width: 54 }]}>LOG</Text>
                  <View style={{ width: 28 }} />
                </View>
              ) : exType === 'reps_only' ? (
                <View style={styles.tableHeaderRow}>
                  <Text style={[styles.headerCell, { flex: 0.6 }]}>SET</Text>
                  <Text style={[styles.headerCell, { flex: 2.8 }]}>REPS</Text>
                  <Text style={[styles.headerCell, { width: 54 }]}>LOG</Text>
                  <View style={{ width: 28 }} />
                </View>
              ) : (
                <View style={styles.tableHeaderRow}>
                  <Text style={[styles.headerCell, { flex: 0.6 }]}>SET</Text>
                  <Text style={[styles.headerCell, { flex: 2 }]}>
                    {exType === 'bodyweight_reps' ? '+EXTRA (KG)' : 'WEIGHT (KG)'}
                  </Text>
                  <Text style={[styles.headerCell, { flex: 1.2 }]}>REPS</Text>
                  <Text style={[styles.headerCell, { width: 54 }]}>LOG</Text>
                  <View style={{ width: 28 }} />
                </View>
              )}

              {/* Set Rows */}
              {se.sets.map((s, setIdx) => {
                const setMetrics = setEntryToMetrics(s, exType, userBodyweightKg);
                const isSetPR = s.logged && isBetterRecordForType(setMetrics, se.pr, exType);

                return (
                  <View key={setIdx}>
                    {s.legacyNote && (
                      <Text style={{ color: '#888888', fontSize: 10, marginLeft: 8, marginBottom: 4 }}>
                        {s.legacyNote} — re-enter using new fields
                      </Text>
                    )}
                    <View style={[styles.tableRow, s.logged && styles.tableRowLogged]}>
                      <View style={[styles.cell, { flex: exType === 'distance_speed' ? 0.38 : 0.6, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }]}>
                        <Text style={[styles.setNumText, s.logged && styles.setNumLogged]}>{s.set_number}</Text>
                        {isSetPR && (
                          <View style={styles.prChip}>
                            <Text style={styles.prChipText}>PR</Text>
                          </View>
                        )}
                      </View>

                      {exType === 'distance_speed' ? (
                        <>
                          <View style={[styles.cell, { flex: 1, paddingHorizontal: 2 }]}>
                            <TextInput
                              style={[
                                styles.inputField,
                                { width: '100%', fontSize: 14, paddingHorizontal: 4 },
                                s.cardioAutoField === 'distance' && !s.logged && { borderColor: '#00FFFF80', color: '#00FFFF' },
                                s.logged && styles.inputFieldLogged,
                              ]}
                              placeholder={s.prevDistance || '0'}
                              placeholderTextColor="#555555"
                              keyboardType="numeric"
                              value={s.distance}
                              onChangeText={(val) => { if (!s.logged) updateCardioSet(exIdx, setIdx, 'distance', val); }}
                              editable={!s.logged}
                            />
                          </View>
                          <View style={[styles.cell, { flex: 1, paddingHorizontal: 2 }]}>
                            <TextInput
                              style={[
                                styles.inputField,
                                { width: '100%', fontSize: 14, paddingHorizontal: 4 },
                                s.cardioAutoField === 'speed' && !s.logged && { borderColor: '#00FFFF80', color: '#00FFFF' },
                                s.logged && styles.inputFieldLogged,
                              ]}
                              placeholder={s.prevSpeed || '0'}
                              placeholderTextColor="#555555"
                              keyboardType="numeric"
                              value={s.speed}
                              onChangeText={(val) => { if (!s.logged) updateCardioSet(exIdx, setIdx, 'speed', val); }}
                              editable={!s.logged}
                            />
                          </View>
                          <View style={[styles.cell, { flex: 1, paddingHorizontal: 2 }]}>
                            <TextInput
                              style={[
                                styles.inputField,
                                { width: '100%', fontSize: 14, paddingHorizontal: 4 },
                                s.cardioAutoField === 'duration' && !s.logged && { borderColor: '#00FFFF80', color: '#00FFFF' },
                                s.logged && styles.inputFieldLogged,
                              ]}
                              placeholder={s.prevDuration || '5:30'}
                              placeholderTextColor="#555555"
                              keyboardType="numbers-and-punctuation"
                              value={s.duration}
                              onChangeText={(val) => { if (!s.logged) updateCardioSet(exIdx, setIdx, 'duration', val); }}
                              editable={!s.logged}
                            />
                          </View>
                        </>
                      ) : exType === 'duration' ? (
                        <View style={[styles.cell, { flex: 2.8, flexDirection: 'row', gap: 6 }]}>
                          <TextInput
                            style={[styles.inputField, { flex: 1 }, s.logged && styles.inputFieldLogged]}
                            placeholder={s.prevDuration || '60'}
                            placeholderTextColor="#555555"
                            keyboardType="numeric"
                            value={s.duration}
                            onChangeText={(val) => { if (!s.logged) updateSet(exIdx, setIdx, 'duration', val); }}
                            editable={!s.logged}
                          />
                          <Pressable
                            style={[styles.pickerBtn, s.logged && { opacity: 0.35 }]}
                            onPress={() => {
                              if (!s.logged) {
                                setPickerTarget({ exIdx, setIdx });
                                setPickerMode('duration');
                              }
                            }}
                            disabled={s.logged}
                          >
                            <Text style={styles.pickerBtnText}>▼</Text>
                          </Pressable>
                        </View>
                      ) : exType === 'reps_only' ? (
                        <View style={[styles.cell, { flex: 2.8 }]}>
                          <TextInput
                            style={[styles.inputField, { width: '100%' }, s.logged && styles.inputFieldLogged]}
                            placeholder={s.prevReps || '0'}
                            placeholderTextColor="#555555"
                            keyboardType="numeric"
                            value={s.reps}
                            onChangeText={(val) => { if (!s.logged) updateSet(exIdx, setIdx, 'reps', val); }}
                            editable={!s.logged}
                          />
                        </View>
                      ) : (
                        <>
                          <View style={[styles.cell, { flex: 2, flexDirection: 'row', gap: 6 }]}>
                            <TextInput
                              style={[styles.inputField, { flex: 1 }, s.logged && styles.inputFieldLogged]}
                              placeholder={s.prevWeight || '0'}
                              placeholderTextColor="#555555"
                              keyboardType="numeric"
                              value={s.weight}
                              onChangeText={(val) => { if (!s.logged) updateSet(exIdx, setIdx, 'weight', val); }}
                              editable={!s.logged}
                            />
                            <Pressable
                              style={[styles.pickerBtn, s.logged && { opacity: 0.35 }]}
                              onPress={() => {
                                if (!s.logged) {
                                  setPickerTarget({ exIdx, setIdx });
                                  setPickerMode('weight');
                                }
                              }}
                              disabled={s.logged}
                            >
                              <Text style={styles.pickerBtnText}>▼</Text>
                            </Pressable>
                          </View>

                          <View style={[styles.cell, { flex: 1.2 }]}>
                            <TextInput
                              style={[styles.inputField, { width: '100%' }, s.logged && styles.inputFieldLogged]}
                              placeholder={s.prevReps || '0'}
                              placeholderTextColor="#555555"
                              keyboardType="numeric"
                              value={s.reps}
                              onChangeText={(val) => { if (!s.logged) updateSet(exIdx, setIdx, 'reps', val); }}
                              editable={!s.logged}
                            />
                          </View>
                        </>
                      )}

                      <View style={{ width: exType === 'distance_speed' ? 46 : 54, alignItems: 'center', justifyContent: 'center' }}>
                        {s.logged ? (
                          <View style={styles.loggedBadge}>
                            <Text style={styles.loggedBadgeText}>✓</Text>
                          </View>
                        ) : (
                          <Pressable
                            style={({ pressed }) => [
                              styles.logSetBtn,
                              exType === 'distance_speed' && { width: 42 },
                              pressed && { opacity: 0.7 },
                            ]}
                            onPress={() => logSet(exIdx, setIdx)}
                          >
                            <Text style={styles.logSetText}>Log</Text>
                          </Pressable>
                        )}
                      </View>

                      <View style={{ width: exType === 'distance_speed' ? 24 : 28, alignItems: 'center' }}>
                        {se.sets.length > 1 && (
                          <Pressable style={styles.deleteSetBtn} onPress={() => removeSet(exIdx, setIdx)}>
                            <Text style={styles.deleteSetText}>−</Text>
                          </Pressable>
                        )}
                      </View>
                    </View>
                  </View>
                );
              })}

              {/* Add Set row */}
              <View style={styles.cardActionsRow}>
                <Pressable
                  style={({ pressed }) =>
                    pressed ? [styles.addSetBtn, { opacity: 0.7 }] : styles.addSetBtn
                  }
                  onPress={() => addSet(exIdx)}
                >
                  <Text style={styles.addSetText}>＋ Add Set</Text>
                </Pressable>
              </View>
            </View>
          );
        })}

        {/* Add Exercise button inside ScrollView */}
        <Pressable
          style={({ pressed }) =>
            pressed ? [styles.addExerciseBtn, { opacity: 0.85 }] : styles.addExerciseBtn
          }
          onPress={() => setShowExerciseModal(true)}
        >
          <Text style={styles.addExerciseText}>＋ Add an Exercise</Text>
        </Pressable>
      </ScrollView>

      {/* Modal: Exercise Picker (Filtered by Category) */}
      <Modal
        visible={showExerciseModal}
        animationType="slide"
        transparent
        onRequestClose={() => setShowExerciseModal(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Select Exercise</Text>
              <Pressable onPress={() => setShowExerciseModal(false)} style={styles.modalCloseBtn}>
                <Text style={styles.modalCloseText}>✕</Text>
              </Pressable>
            </View>

            <FlatList
              data={filteredAvailableExercises}
              ListHeaderComponent={
                <>
                  {/* Category Chips */}
                  <View className="mb-4">
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} className="flex-row">
                      {CATEGORIES.map(cat => (
                        <Pressable
                          key={cat}
                          onPress={() => setSelectedCategory(cat)}
                          className={`px-4 py-2 rounded-full mr-2 ${selectedCategory === cat ? 'bg-[#39FF14]' : 'bg-[#1A1A1A] border border-[#222222]'}`}
                        >
                          <Text className={`font-bold ${selectedCategory === cat ? 'text-black' : 'text-white'}`}>
                            {cat === 'All' ? 'All' : cat.charAt(0).toUpperCase() + cat.slice(1)}
                          </Text>
                        </Pressable>
                      ))}
                    </ScrollView>
                  </View>

                  <TextInput
                    className="bg-[#1A1A1A] border border-[#1E1E1E] text-white px-4 py-3 rounded-xl mt-4 mb-4 placeholder-[#888888]"
                    placeholder="Search exercises..."
                    placeholderTextColor="#888888"
                    value={exerciseSearchQuery}
                    onChangeText={setExerciseSearchQuery}
                  />
                </>
              }
              keyExtractor={item => item.id}
              initialNumToRender={10}
              maxToRenderPerBatch={10}
              windowSize={5}
              removeClippedSubviews={true}
              contentContainerStyle={{ paddingBottom: 20 }}
              renderItem={({ item }) => {
                const isAlreadyIn = selectedExercises.some(se => se.exercise.id === item.id);
                return (
                  <Pressable
                    className={`bg-[#1A1A1A] p-4 rounded-xl mb-3 flex-row justify-between items-center ${isAlreadyIn ? 'opacity-40' : ''}`}
                    style={({ pressed }) => pressed && !isAlreadyIn ? { opacity: 0.8 } : {}}
                    onPress={() => handleSelectExerciseToAdd(item)}
                    disabled={isAlreadyIn}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', flex: 1, paddingRight: 12 }}>
                      <Text style={{ fontSize: 16, marginRight: 8 }}>{getExerciseEmoji(item)}</Text>
                      <Text className={`text-base font-medium flex-shrink ${isAlreadyIn ? 'text-[#666666]' : 'text-white'}`}>
                        {item.name}
                      </Text>
                    </View>
                    {isAlreadyIn ? (
                      <Text style={styles.addedBadgeText}>Added</Text>
                    ) : (
                      <View className="bg-[#39FF14]/10 w-8 h-8 rounded-lg items-center justify-center">
                        <Text className="text-[#39FF14] font-bold text-lg leading-tight">+</Text>
                      </View>
                    )}
                  </Pressable>
                );
              }}
              ListEmptyComponent={
                <Text style={styles.emptyListText}>No exercises in library. Go to Manage Exercises on House tab to create some!</Text>
              }
            />
          </View>
        </View>
      </Modal>

      {/* Modal: Quick Preset Picker (Weight or Duration) */}
      <Modal
        visible={pickerMode !== null}
        animationType="fade"
        transparent
        onRequestClose={() => setPickerMode(null)}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, { maxHeight: '60%' }]}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>
                {pickerMode === 'duration' ? 'Select Duration (sec)' : 'Select Standard Weight (kg)'}
              </Text>
              <Pressable onPress={() => setPickerMode(null)} style={styles.modalCloseBtn}>
                <Text style={styles.modalCloseText}>✕</Text>
              </Pressable>
            </View>

            <FlatList
              data={pickerMode === 'duration' ? STANDARD_DURATIONS : STANDARD_WEIGHTS}
              keyExtractor={item => item}
              numColumns={3}
              columnWrapperStyle={{ gap: 10 }}
              contentContainerStyle={{ paddingBottom: 20, gap: 10 }}
              renderItem={({ item }) => (
                <Pressable
                  style={({ pressed }) => [
                    styles.weightGridItem,
                    pressed && { backgroundColor: '#39FF14', borderColor: '#39FF14' }
                  ]}
                  onPress={() => {
                    if (pickerTarget) {
                      updateSet(
                        pickerTarget.exIdx,
                        pickerTarget.setIdx,
                        pickerMode === 'duration' ? 'duration' : 'weight',
                        item
                      );
                    }
                    setPickerMode(null);
                  }}
                >
                  <Text style={styles.weightGridText}>
                    {pickerMode === 'duration' ? formatDurationSeconds(Number(item)) : `${item} kg`}
                  </Text>
                </Pressable>
              )}
            />
          </View>
        </View>
      </Modal>

      {/* Modal: Date Picker */}
      <Modal
        visible={showDatePicker}
        animationType="fade"
        transparent
        onRequestClose={() => setShowDatePicker(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, { maxHeight: '60%' }]}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Select Workout Date</Text>
              <Pressable onPress={() => setShowDatePicker(false)} style={styles.modalCloseBtn}>
                <Text style={styles.modalCloseText}>✕</Text>
              </Pressable>
            </View>

            <FlatList
              data={pastDates}
              keyExtractor={(item) => item.toISOString()}
              contentContainerStyle={{ paddingBottom: 20 }}
              renderItem={({ item }) => {
                const isSelected = item.getDate() === workoutDate.getDate() && item.getMonth() === workoutDate.getMonth() && item.getFullYear() === workoutDate.getFullYear();
                return (
                  <Pressable
                    style={[
                      styles.exerciseSelectItem,
                      isSelected && { borderColor: '#39FF14', backgroundColor: '#0D1A0D' }
                    ]}
                    onPress={() => {
                      setWorkoutDate(item);
                      setShowDatePicker(false);
                    }}
                  >
                    <Text style={[styles.exerciseSelectText, isSelected && { color: '#39FF14', fontWeight: 'bold' }]}>
                      {formatDateDisplay(item)}
                    </Text>
                    {isSelected && <Text style={{ color: '#39FF14', fontSize: 18, fontWeight: 'bold' }}>✓</Text>}
                  </Pressable>
                );
              }}
            />
          </View>
        </View>
      </Modal>

      {isLoading && (
        <View style={styles.loadingOverlay}>
          <ActivityIndicator size="large" color="#39FF14" />
        </View>
      )}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0A0A0A',
    paddingTop: 50,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingBottom: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#1A1A1A',
  },
  closeBtnContainer: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#1A1A1A',
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeBtn: {
    fontSize: 16,
    color: '#AAAAAA',
    fontWeight: 'bold',
  },
  timerContainer: {
    backgroundColor: '#141414',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#222222',
  },
  timerText: {
    fontSize: 16,
    fontWeight: 'bold',
    color: '#39FF14',
    fontVariant: ['tabular-nums'],
  },
  finishBtn: {
    backgroundColor: '#39FF14',
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 12,
    shadowColor: '#39FF14',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.4,
    shadowRadius: 6,
    elevation: 5,
  },
  finishBtnText: {
    fontSize: 15,
    fontWeight: 'bold',
    color: '#0A0A0A',
    letterSpacing: 0.3,
  },
  stickyFooter: {
    flexDirection: 'row',
    gap: 12,
    paddingHorizontal: 20,
    paddingVertical: 14,
    paddingBottom: 20,
    backgroundColor: '#0A0A0A',
    borderTopWidth: 1,
    borderTopColor: '#1C1C1C',
  },
  footerAddBtn: {
    flex: 1,
    paddingVertical: 14,
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: '#333333',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#141414',
  },
  scrollContent: {
    paddingHorizontal: 20,
    paddingBottom: 60,
  },
  sessionHeader: {
    marginTop: 20,
    marginBottom: 20,
  },
  categoryTitle: {
    fontSize: 28,
    fontWeight: 'bold',
    color: '#FFFFFF',
  },
  categorySub: {
    fontSize: 14,
    color: '#888888',
    marginTop: 4,
  },
  emptySessionBox: {
    backgroundColor: '#141414',
    borderRadius: 18,
    padding: 36,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#222222',
    marginBottom: 20,
  },
  emptySessionEmoji: {
    fontSize: 48,
    marginBottom: 12,
  },
  emptySessionText: {
    fontSize: 15,
    color: '#888888',
    textAlign: 'center',
    lineHeight: 22,
  },
  exerciseCard: {
    backgroundColor: '#141414',
    borderRadius: 18,
    padding: 18,
    marginBottom: 20,
    borderWidth: 1,
    borderColor: '#222222',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 4,
  },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 16,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#1E1E1E',
  },
  exerciseTitle: {
    fontSize: 19,
    fontWeight: 'bold',
    color: '#FFFFFF',
    marginBottom: 6,
  },
  prBadge: {
    alignSelf: 'flex-start',
    backgroundColor: '#1A2E1A',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#39FF1440',
  },
  prBadgeNew: {
    backgroundColor: '#0D2B0D',
    borderColor: '#39FF14',
    borderWidth: 1.5,
  },
  prBadgeText: {
    fontSize: 12,
    fontWeight: 'bold',
    color: '#39FF14',
  },
  prBadgeNewText: {
    fontSize: 12,
    fontWeight: 'bold',
    color: '#39FF14',
  },
  noPrText: {
    fontSize: 12,
    color: '#666666',
    fontStyle: 'italic',
  },
  prChip: {
    backgroundColor: '#39FF14',
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 4,
    marginLeft: 4,
  },
  prChipText: {
    color: '#000000',
    fontSize: 9,
    fontWeight: '900',
  },
  removeExBtn: {
    padding: 4,
  },
  removeExText: {
    fontSize: 16,
    color: '#666666',
  },
  tableHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 10,
    paddingHorizontal: 4,
  },
  headerCell: {
    fontSize: 11,
    fontWeight: 'bold',
    color: '#888888',
    textAlign: 'center',
  },
  tableRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 10,
    paddingHorizontal: 4,
  },
  cell: {
    justifyContent: 'center',
    alignItems: 'center',
  },
  setNumText: {
    fontSize: 16,
    fontWeight: 'bold',
    color: '#39FF14',
  },
  inputField: {
    backgroundColor: '#0A0A0A',
    borderWidth: 1,
    borderColor: '#2A2A2A',
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 8,
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '600',
    textAlign: 'center',
  },
  pickerBtn: {
    backgroundColor: '#1E1E1E',
    borderWidth: 1,
    borderColor: '#2A2A2A',
    borderRadius: 10,
    paddingHorizontal: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },
  pickerBtnText: {
    color: '#39FF14',
    fontSize: 12,
    fontWeight: 'bold',
  },
  deleteSetBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#2A1A1A',
    justifyContent: 'center',
    alignItems: 'center',
  },
  deleteSetText: {
    color: '#FF4444',
    fontSize: 18,
    fontWeight: 'bold',
    marginTop: -2,
  },
  cardActionsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 6,
  },
  addSetBtn: {
    marginTop: 6,
    paddingVertical: 12,
    paddingHorizontal: 20,
    alignItems: 'center',
    borderRadius: 12,
    backgroundColor: '#1A1A1A',
    borderWidth: 1,
    borderColor: '#2A2A2A',
    borderStyle: 'dashed',
  },
  addSetText: {
    color: '#39FF14',
    fontSize: 14,
    fontWeight: '600',
  },
  saveBtn: {
    marginTop: 6,
    paddingVertical: 12,
    paddingHorizontal: 20,
    alignItems: 'center',
    borderRadius: 12,
    backgroundColor: '#1A1A1A',
    borderWidth: 1,
    borderColor: '#2A2A2A',
    borderStyle: 'dashed',
  },
  saveBtnText: {
    color: '#39FF14',
    fontSize: 14,
    fontWeight: '600',
  },
  addExerciseBtn: {
    backgroundColor: '#141414',
    borderWidth: 1.5,
    borderColor: '#39FF14',
    borderRadius: 16,
    paddingVertical: 18,
    alignItems: 'center',
    marginBottom: 30,
    shadowColor: '#39FF14',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 10,
    elevation: 4,
  },
  addExerciseText: {
    color: '#39FF14',
    fontSize: 17,
    fontWeight: 'bold',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.85)',
    justifyContent: 'flex-end',
  },
  modalContent: {
    backgroundColor: '#141414',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 24,
    maxHeight: '75%',
    borderWidth: 1,
    borderColor: '#2A2A2A',
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 20,
    paddingBottom: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#222222',
  },
  modalTitle: {
    fontSize: 20,
    fontWeight: 'bold',
    color: '#FFFFFF',
  },
  modalCloseBtn: {
    padding: 4,
  },
  modalCloseText: {
    fontSize: 18,
    color: '#AAAAAA',
  },
  exerciseSelectItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 16,
    paddingHorizontal: 16,
    borderRadius: 12,
    marginBottom: 8,
    backgroundColor: '#1A1A1A',
    borderWidth: 1,
    borderColor: '#222222',
  },
  exerciseSelectText: {
    fontSize: 16,
    color: '#FFFFFF',
    fontWeight: '500',
  },
  addArrowText: {
    fontSize: 18,
    color: '#39FF14',
    fontWeight: 'bold',
  },
  addedBadgeText: {
    fontSize: 12,
    color: '#666666',
    fontWeight: 'bold',
  },
  emptyListText: {
    color: '#666666',
    textAlign: 'center',
    lineHeight: 22,
    padding: 20,
  },
  weightGridItem: {
    flex: 1,
    backgroundColor: '#1A1A1A',
    paddingVertical: 14,
    alignItems: 'center',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#2A2A2A',
  },
  weightGridText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: 'bold',
  },
  summaryContainer: {
    paddingHorizontal: 24,
    paddingTop: 80,
    alignItems: 'center',
  },
  summaryEmoji: {
    fontSize: 64,
    marginBottom: 16,
  },
  summaryTitle: {
    fontSize: 30,
    fontWeight: 'bold',
    color: '#FFFFFF',
    marginBottom: 32,
  },
  summaryStatsRow: {
    flexDirection: 'row',
    gap: 16,
    marginBottom: 16,
    width: '100%',
  },
  summaryStat: {
    flex: 1,
    backgroundColor: '#141414',
    borderRadius: 16,
    padding: 20,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#222222',
  },
  summaryStatValue: {
    fontSize: 24,
    fontWeight: 'bold',
    color: '#39FF14',
  },
  summaryStatLabel: {
    fontSize: 13,
    color: '#888888',
    marginTop: 6,
  },
  prSection: {
    width: '100%',
    backgroundColor: '#142214',
    borderRadius: 16,
    padding: 20,
    marginTop: 16,
    borderWidth: 1,
    borderColor: '#39FF1440',
  },
  prSectionTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    color: '#39FF14',
    marginBottom: 12,
  },
  prItem: {
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#2A3A1A',
  },
  prItemText: {
    fontSize: 16,
    color: '#FFFFFF',
  },
  doneBtn: {
    backgroundColor: '#39FF14',
    borderRadius: 16,
    paddingVertical: 18,
    width: '100%',
    alignItems: 'center',
    marginTop: 32,
    marginBottom: 40,
  },
  doneBtnText: {
    fontSize: 18,
    fontWeight: 'bold',
    color: '#0A0A0A',
  },
  loadingOverlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(10,10,10,0.7)',
    alignItems: 'center',
    justifyContent: 'center',
  },

  // ── Logged Set Row Styles ─────────────────────────────────────────
  tableRowLogged: {
    backgroundColor: 'rgba(57,255,20,0.05)',
    borderRadius: 10,
    borderLeftWidth: 3,
    borderLeftColor: '#39FF14',
    paddingLeft: 4,
  },
  setNumLogged: {
    color: '#39FF14',
  },
  inputFieldLogged: {
    backgroundColor: '#0D1A0D',
    borderColor: '#39FF1440',
    color: '#39FF14',
  },
  logSetBtn: {
    backgroundColor: '#1A2E1A',
    borderWidth: 1.5,
    borderColor: '#39FF14',
    borderRadius: 8,
    paddingVertical: 6,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
    width: 46,
  },
  logSetText: {
    color: '#39FF14',
    fontSize: 12,
    fontWeight: 'bold',
  },
  loggedBadge: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: '#1A2E1A',
    borderWidth: 1.5,
    borderColor: '#39FF14',
    alignItems: 'center',
    justifyContent: 'center',
  },
  loggedBadgeText: {
    color: '#39FF14',
    fontSize: 14,
    fontWeight: 'bold',
  },

  // ── Summary Screen Styles ─────────────────────────────────────────
  summarySubtitle: {
    fontSize: 14,
    color: '#888888',
    marginBottom: 28,
    marginTop: -4,
  },
  exercisesSection: {
    width: '100%',
    marginTop: 24,
    marginBottom: 8,
  },
  exercisesSectionTitle: {
    fontSize: 14,
    color: '#555555',
    fontWeight: '600',
    textAlign: 'center',
    marginBottom: 16,
    letterSpacing: 1,
  },
  exerciseSummaryCard: {
    backgroundColor: '#141414',
    borderRadius: 16,
    padding: 16,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#222222',
  },
  exerciseSummaryName: {
    fontSize: 17,
    fontWeight: 'bold',
    color: '#FFFFFF',
    marginBottom: 12,
  },
  exerciseSummaryHeaderRow: {
    flexDirection: 'row',
    marginBottom: 6,
    paddingHorizontal: 4,
  },
  exerciseSummaryHeaderCell: {
    fontSize: 10,
    fontWeight: 'bold',
    color: '#555555',
    textAlign: 'center',
    letterSpacing: 0.5,
  },
  setDetailRow: {
    flexDirection: 'row',
    paddingVertical: 9,
    paddingHorizontal: 4,
    borderRadius: 8,
  },
  setDetailRowAlt: {
    backgroundColor: '#0F0F0F',
  },
  setDetailCell: {
    fontSize: 14,
    fontWeight: '600',
    color: '#FFFFFF',
    textAlign: 'center',
  },
  setDetailCellMuted: {
    fontSize: 12,
    color: '#39FF14',
    textAlign: 'center',
    fontWeight: '500',
  },
});
