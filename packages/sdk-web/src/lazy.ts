/** Classic script build only (scripts/build.mjs): absolute URL of a lazy file, next to the script itself. */
const src = (document.currentScript as HTMLScriptElement | null)?.src;
export const lazy = (file: string): string => (src ? new URL(file, src).href : file);
