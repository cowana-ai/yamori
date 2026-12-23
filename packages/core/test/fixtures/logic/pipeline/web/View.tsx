export function Badge({ theme }: { theme: string }) {
  return <span className={theme === 'dark' ? 'light' : 'dark'}>{theme === 'dark' ? <b>Dark</b> : <i>Light</i>}</span>;
}
