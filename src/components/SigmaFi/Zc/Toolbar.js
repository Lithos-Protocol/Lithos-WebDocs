/* The market's sticky toolbar, under the SigmaFi bar. It publishes its height as --zc-tools so
 * sticky sidebars below it know where to stop. */
import React, { useEffect, useRef } from 'react';
import { Seg } from './ui';
import s from './zc.module.css';

export const MODES = [['simple', 'Simple'], ['advanced', 'Advanced']];

export function ModeSwitch({ mode, onMode }) {
  return <Seg label="Market view" value={mode} onChange={onMode} options={MODES} />;
}

export default function Toolbar({ children }) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current, app = el?.closest(`.${s.app}`);
    if (!el || !app) return;
    const set = () => app.style.setProperty('--zc-tools', `${Math.round(el.getBoundingClientRect().height)}px`);
    const ro = new ResizeObserver(set); ro.observe(el); set();
    return () => ro.disconnect();
  }, []);
  return <div className={s.toolbar} ref={ref}><div className={s.toolbarIn}>{children}</div></div>;
}
