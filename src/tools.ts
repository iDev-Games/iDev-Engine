/**
 * `import { ... } from 'idev-engine/tools'` - checking models and sounds while you build: lint, silhouettes, tracing a reference picture, and the sound lab.
 * Not meant to ship in a game. These may change in a minor version.
 */
export { edgeMapFromGray, edgeMapFromRGBA, edgeF1, fitModel, type FitParam, type FitTarget, type FitResult } from './modeling/fit';
export { traceTube, traceHull, silhouetteCurves, maskFromRGBA, skinMask, components, rowRuns, type Mask, type TraceOptions, type TraceResult } from './modeling/trace';
export { modelProfile, faceLandmarks, findLandmarks, compareLandmarks, type Profile, type Landmark, type LandmarkSpec, type LandmarkDiff } from './modeling/landmarks';
export { soundMetrics, spectrogram, soundLint, compareSounds, thirdOctave, encodeWav, decodeWav, fft, type SoundMetrics, type LintTarget, type SoundLintIssue } from './audio/analyze';
export { SOUND_CATALOG, soundNames, type SoundSpec } from './audio/catalog';
export { fitRecipe, refineRecipe, recipeToCode, bandEdges, type SoundRecipe, type RecipeLayer, type FitOptions } from './audio/recipe';
export { lintModel, lintSurfaces, lintSmoothness, type LintIssue, type SurfaceIssue, type SmoothIssue } from './modeling/lint';
export { rasterize, maskIoU, normalizeMask, normalizeGray, type RasterResult } from './modeling/raster';
