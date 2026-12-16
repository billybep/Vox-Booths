// iPhone and iPad launch screens for the installed web app (Add to Home Screen). iOS shows one only when its exact
// pixel size and media query match the device, so each size is listed here; Android builds its splash itself from the
// manifest (background_color + icon). Images: public/splash/, made by scripts/generate-pwa-icons.mjs --only=splash.
// [CSS width, CSS height, device pixel ratio] in portrait.
export const SPLASH_DEVICES = [
  [440, 956, 3], [402, 874, 3], [430, 932, 3], [393, 852, 3], [428, 926, 3], [390, 844, 3], [375, 812, 3],
  [414, 896, 3], [414, 896, 2], [414, 736, 3], [375, 667, 2], [320, 568, 2],
  [1024, 1366, 2], [834, 1194, 2], [820, 1180, 2], [834, 1112, 2], [810, 1080, 2], [768, 1024, 2],
]
export const splashFile = (w, h, r) => `/splash/launch-${w * r}x${h * r}.png`
export const splashMedia = (w, h, r) => `(device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${r}) and (orientation: portrait)`
