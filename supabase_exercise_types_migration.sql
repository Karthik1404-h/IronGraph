-- ====================================================================
-- IronGraph: Multi-Type Exercise Tracking & Calisthenics Volume Migration
-- Run this in your Supabase Dashboard -> SQL Editor
-- ====================================================================

-- 1. Extend exercises table with tracking_type and bw_multiplier
-- ====================================================================
ALTER TABLE public.exercises
  ADD COLUMN IF NOT EXISTS tracking_type TEXT NOT NULL DEFAULT 'weighted_reps';

ALTER TABLE public.exercises
  ADD COLUMN IF NOT EXISTS bw_multiplier NUMERIC NOT NULL DEFAULT 1.0;

ALTER TABLE public.exercises
  DROP CONSTRAINT IF EXISTS exercises_tracking_type_check;

ALTER TABLE public.exercises
  ADD CONSTRAINT exercises_tracking_type_check
  CHECK (tracking_type IN ('weighted_reps', 'bodyweight_reps', 'distance_speed', 'duration', 'reps_only'));

-- 2. Extend workout_sets table with cardio / duration / bodyweight snapshot columns
-- ====================================================================
ALTER TABLE public.workout_sets
  ADD COLUMN IF NOT EXISTS distance_km NUMERIC DEFAULT 0;

ALTER TABLE public.workout_sets
  ADD COLUMN IF NOT EXISTS speed_kmh NUMERIC DEFAULT 0;

ALTER TABLE public.workout_sets
  ADD COLUMN IF NOT EXISTS duration_seconds INTEGER DEFAULT 0;

ALTER TABLE public.workout_sets
  ADD COLUMN IF NOT EXISTS bodyweight_kg NUMERIC;

ALTER TABLE public.workout_sets
  ADD COLUMN IF NOT EXISTS exercise_order INTEGER DEFAULT 0;

-- 3. Backfill tracking_type for existing exercises
-- ====================================================================
UPDATE public.exercises
SET tracking_type = CASE
  WHEN equipment IN ('stationary bike', 'elliptical machine', 'stepmill machine', 'upper body ergometer', 'skierg machine')
    OR (
      name ~* '\m(runs?|running|jogs?|jogging|walks?|walking|sprints?|sprinting|treadmill|cycling|biking|stationary bike|elliptical|stepmill|cycle cross trainer|wheel run|swimming|swim|hiking|hike|rowing|ski ergometer|hands bike)\M'
      AND name !~* '\m(lunges?|medicine ball|air bike|farmer''?s? walk|waiter walk|suitcase walk|crab walk|wall walk|monster walk|bear crawl|inchworm)\M'
      AND COALESCE(equipment, '') NOT IN (
        'barbell', 'dumbbell', 'kettlebell', 'cable', 'ez barbell',
        'smith machine', 'trap bar', 'band', 'resistance band',
        'medicine ball', 'stability ball', 'bosu ball', 'wheel roller',
        'roller', 'hammer', 'tire', 'sled machine'
      )
    )
    THEN 'distance_speed'
  WHEN name ~* '\m(planks?|holds?|wall sits?|dead hangs?|active hangs?|l-sits?|v-sits?|planche|front lever|back lever|human flag|maltese|jump rope|skipping|battling ropes?)\M'
    AND name !~* '\m(reps|raises|push[- ]?ups?|pull[- ]?ups?|rear fly|taps?)\M'
    AND COALESCE(equipment, '') NOT IN ('dumbbell', 'barbell')
    THEN 'duration'
  WHEN name ~* '\m(punch(es|ing)?|jabs?|hooks?|uppercuts?|shadow ?box(ing)?|sparring|roundhouse|front kicks?|side kicks?|high kicks?|kicks?|kicking|jumping jacks?)\M'
    AND COALESCE(equipment, '') NOT IN (
      'barbell', 'dumbbell', 'kettlebell', 'cable', 'ez barbell',
      'smith machine', 'trap bar', 'band', 'resistance band',
      'medicine ball', 'stability ball', 'bosu ball', 'wheel roller',
      'roller', 'hammer', 'tire', 'sled machine'
    )
    THEN 'reps_only'
  WHEN equipment = 'body weight' OR category = 'Calisthenics'
    THEN 'bodyweight_reps'
  ELSE 'weighted_reps'
END;

-- 4. Backfill biomechanical bodyweight multipliers for bodyweight exercises
-- ====================================================================
UPDATE public.exercises
SET bw_multiplier = CASE
  WHEN tracking_type <> 'bodyweight_reps' THEN 1.0
  WHEN name ~* '\m(bench dips?|floor dips?|triceps dips floor)\M' THEN 0.65
  WHEN name ~* '\m(pull[- ]?ups?|chin[- ]?ups?|muscle[- ]?ups?|dips?|handstand push[- ]?ups?|skin the cat)\M' THEN 1.0
  WHEN name ~* '\m(push[- ]?ups?|pushups?)\M' AND name ~* '\mincline\M' THEN 0.5
  WHEN name ~* '\m(push[- ]?ups?|pushups?)\M' AND name ~* '\mdecline\M' THEN 0.75
  WHEN name ~* '\m(push[- ]?ups?|pushups?)\M' THEN 0.65
  WHEN name ~* '\m(inverted rows?|australian|body rows?|bodyweight.*rows?|suspended rows?)\M' THEN 0.6
  WHEN name ~* '\m(squats?|lunges?|calf raises?|calves|step[- ]?ups?|glutes?|bridges?|hip thrusts?)\M' THEN 0.7
  WHEN category = 'waist'
    OR name ~* '\m(sit[- ]?ups?|crunch(es)?|leg raises?|windshield|dragon flag|hollow|arch|mountain climbers?|toes to bar|flutters?)\M'
    THEN 0.45
  ELSE 1.0
END;

SELECT 'Multi-type exercise tracking migration completed!' AS status;
