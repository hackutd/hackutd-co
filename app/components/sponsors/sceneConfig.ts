export const SPONSORS_LAYOUT = {
  // One viewport is visible; the remaining 125vh drives the logo rail.
  desktopStageHeight: "lg:h-[225vh]",
} as const;

export const TOWER_CAMERA = {
  globeBoundingRadius: 38,
  // More distance leaves room for the supports beneath the globe.
  fitOffset: 2.85,
  // Crown position as a fraction down the canvas.
  ballTopMargin: 0.15,
} as const;
