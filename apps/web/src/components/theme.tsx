'use client';

import { useEffect, useState } from 'react';

export type ThemePreference = 'system' | 'light' | 'dark';

/**
 * Runs before first paint so the stored theme never flashes. It also follows the
 * system setting and changes made in other tabs for as long as the page lives.
 */
export const themeScript = `(function(){
var q=window.matchMedia('(prefers-color-scheme: dark)');
function read(){try{var v=localStorage.getItem('theme');return v==='light'||v==='dark'?v:'system'}catch(e){return 'system'}}
function apply(p){document.documentElement.dataset.theme=p==='system'?(q.matches?'dark':'light'):p}
apply(read());
q.addEventListener('change',function(){apply(read())});
window.addEventListener('storage',function(e){if(e.key==='theme')apply(read())});
window.__applyTheme=apply;
})();`;

declare global {
  interface Window {
    __applyTheme?: (preference: ThemePreference) => void;
  }
}

/** Stored per browser. */
export function ThemeChooser() {
  const [preference, setPreference] = useState<ThemePreference>('system');

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem('theme');
      if (stored === 'light' || stored === 'dark') setPreference(stored);
    } catch {
      // Storage can be blocked; the system theme still applies.
    }
  }, []);

  function choose(next: ThemePreference) {
    setPreference(next);
    try {
      window.localStorage.setItem('theme', next);
    } catch {
      // Applies for this page only.
    }
    window.__applyTheme?.(next);
  }

  return (
    <fieldset className="text-sm">
      <legend className="mb-1 text-muted">Theme</legend>
      <div className="flex gap-1">
        {(['system', 'light', 'dark'] as const).map((value) => (
          <label key={value} className="cursor-pointer">
            <input type="radio" name="theme" value={value} checked={preference === value} onChange={() => choose(value)} className="peer sr-only" />
            <span className="block rounded-control border border-control px-2 py-1 capitalize peer-checked:border-accent peer-checked:bg-accent peer-checked:text-on-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent">
              {value}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
