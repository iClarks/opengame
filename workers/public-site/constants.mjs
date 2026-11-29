/** Shared by the public-site build and the Worker. Catalog zips stay on the public CDN. */
export const bundleOrigin = 'https://releases.open-design.ai';
export const bundlePrefix = 'open-game/games/objects/';
export const bundleRoute = '/catalog-bundles/';
export const maxBundleBytes = 150 * 1024 * 1024;
export const workerName = 'opengame';
