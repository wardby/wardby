/**
 * Light, Dark or System (app/theme.ts): the saved choice goes on <html> before the first paint, so a page never
 * flashes the other theme. A fixed script (no request data); storage that cannot be read leaves System.
 */
export const THEME_BOOT =
  'try{var t=localStorage.getItem("wardby.theme");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch(e){}';
