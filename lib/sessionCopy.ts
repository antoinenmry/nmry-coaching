import type { ExerciseInstance } from "@/lib/types";

/**
 * Charge (ou allure) « utilisée à S-1 » d'un exercice : le poids saisi par le sportif, sinon le
 * poids le plus lourd de ses séries de travail (le sportif renseigne souvent le détail des séries
 * sans remplir le poids global). 0 = rien à conserver.
 */
export function lastWeekLoad(ex: ExerciseInstance): number {
  const logs = (ex.setLogs ?? []).filter((l) => l.kind !== "warmup" && l.w > 0);
  const maxLog = logs.length > 0 ? Math.max(...logs.map((l) => l.w)) : 0;
  return Math.max(ex.weightClient ?? 0, maxLog);
}

/**
 * Perf « S-1 » à afficher la semaine suivante : la charge la plus lourde et le nombre de répétitions
 * faites à cette charge (meilleure série). Répétitions absentes si le sportif n'a saisi que le poids.
 * Les séries ratées ne comptent pas comme réalisées, sauf s'il n'y a rien d'autre.
 */
export function lastWeekPerf(ex: ExerciseInstance): { w: number; r?: number } | undefined {
  const work = (ex.setLogs ?? []).filter((l) => l.kind !== "warmup" && l.w > 0);
  const done = work.filter((l) => l.kind !== "fail");
  const logs = done.length > 0 ? done : work;
  const maxLog = logs.length > 0 ? Math.max(...logs.map((l) => l.w)) : 0;
  const w = Math.max(ex.weightClient ?? 0, maxLog);
  if (w <= 0) return undefined;
  const reps = logs.filter((l) => l.w === w && l.r > 0).map((l) => l.r);
  return reps.length > 0 ? { w, r: Math.max(...reps) } : { w };
}
