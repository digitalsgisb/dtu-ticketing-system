import type { ReactNode } from "react";

const icons: Record<string, ReactNode> = {
  PROD1: <><ellipse cx="7" cy="12" rx="3.5" ry="7" /><circle cx="7" cy="12" r="1.2" /><path d="M7 5h10c1.9 0 3.5 3.1 3.5 7s-1.6 7-3.5 7H7" /><path d="M20.5 12v7" /></>,
  PROD2: <><circle cx="6" cy="6.5" r="2.5" /><circle cx="6" cy="17.5" r="2.5" /><path d="M8.2 7.8 20 17M8.2 16.2 20 7" /></>,
  MTN: <path d="M14.5 6.5a4 4 0 0 1 5-3.4l-2.6 2.6 1.4 2.9 2.9-.9a4 4 0 0 1-5.4 4.4L8.6 19.300a2.200 2.200 0 0 1-3.900-2.900l7.100-7.200" />,
  SHE: <><path d="M12 3 5 5.500V11c0 4.700 3 8.200 7 10 4-1.800 7-5.300 7-10V5.500z" /><path d="M12 8.500v6M9 11.500h6" /></>,
  DTU: <><rect x="7" y="7" width="10" height="10" rx="2" /><path d="M10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4" /></>,
  RND: <><path d="M9.500 3h5M10.500 3v6L5 18.500A1.700 1.700 0 0 0 6.500 21h11a1.700 1.700 0 0 0 1.500-2.500L13.500 9V3" /><path d="M7.800 14.500h8.400" /></>,
  QM: <><circle cx="10.500" cy="10.500" r="6.500" /><path d="m15.300 15.300 5.200 5.200M7.800 10.600l2 2 3.600-3.900" /></>,
  MMD: <><path d="m12 3 8 4.300v9.400L12 21l-8-4.300V7.300z" /><path d="m4 7.300 8 4.400 8-4.400M12 11.700V21M8 5.200l8 4.300" /></>,
  LOG: <><path d="M3 6h11v10H3zM14 9.500h3.800L21 13v3h-7" /><circle cx="7" cy="17.500" r="1.800" /><circle cx="17" cy="17.500" r="1.800" /></>,
  HR: <><circle cx="9" cy="8" r="3.300" /><path d="M3 19.500c.4-3.600 2.700-5.500 6-5.500s5.600 1.900 6 5.500M15.500 5a3.200 3.200 0 0 1 0 6M17.500 14.300c2 .7 3.200 2.500 3.500 5.200" /></>,
  ACC: <><rect x="5" y="3" width="14" height="18" rx="2" /><path d="M8.500 7h7M8.500 11.500h.01M12 11.500h.01M15.500 11.500h.01M8.500 16h.01M12 16h.01M15.500 16h.01" /></>,
  BD: <><path d="M4 20V4M4 20h16" /><path d="m7.500 15 4-4.500 3 2.500L20 7M15.800 7H20v4.200" /></>
};
export function DepartmentIcon({ code }: { code: string }) {
  return <svg className="dt-icon" viewBox="0 0 24 24" aria-hidden="true">{icons[code] ?? <path d="M12 21v-8M12 13C7 13 5 9.500 5 5c4.500 0 7 2.500 7 8zM12 10c0-4 2.500-6 7-6 0 4.500-2 7.500-7 8" />}</svg>;
}
/** Completed is a tick; completed and still being monitored is a tick on a screen. */
export function DoneIcon({ monitoring }: { monitoring: boolean }) {
  return <svg className={`dt-done${monitoring ? " is-screen" : ""}`} viewBox="0 0 24 24" aria-hidden="true">{monitoring ? <><rect x="2.500" y="3" width="19" height="14" rx="2.500" /><path d="M8 21h8M12 17v4M8 10l3 3 5-5.500" /></> : <path d="m4.500 12.500 5 5 10-11" />}</svg>;
}
export function CrownIcon() {
  return <svg className="dt-crown" viewBox="0 0 24 16" aria-hidden="true"><path d="M2.500 3.500 7 8l5-6.500L17 8l4.500-4.500L19.800 14H4.200z" /></svg>;
}
export function PersonIcon() {
  return <svg className="dt-person" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8.500" r="4" /><path d="M4 21c.5-4.500 3.500-7 8-7s7.500 2.500 8 7z" /></svg>;
}
