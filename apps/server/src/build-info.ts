import rootPackage from '../../../package.json' with { type: 'json' };

/**
 * The kind of this build. Source runs (tests, `npm run dev`, `npm run serve`) are `development`.
 * The packaging step replaces this file's value with `production`; until packaging exists
 * (`T-003`), every build is a development build.
 */
export const BUILD_KIND: 'development' | 'production' = 'development';

/** The app version, from the root `package.json`. */
export const VERSION: string = rootPackage.version;
