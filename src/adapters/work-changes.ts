import { watch } from 'node:fs';
import { isDeniedPath, type SourcePaths } from '../shared/paths.ts';
import { readOnlyFs } from './read-only-fs.ts';

/** Hints only. No content or paths escape. The bounded read-only collectors remain authoritative,
 * including when native notifications are unavailable, coalesce or arrive before the final line. */
export function watchWorkChanges(paths: SourcePaths, signal: AbortSignal, wake: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  signal.addEventListener('abort',()=>clearTimeout(timer),{once:true});
  for (const root of [paths.ezcoder.sessions, paths.ezcoder.playEvidence, paths.ezcoder.playSessions]) {
    let wasMissing=false;
    const attach=()=>void readOnlyFs.stat(root).then(stat => {
      if (signal.aborted) return;
      if (!stat?.isDirectory()) {
        wasMissing=true;
        const retry=setTimeout(()=>{ if(!signal.aborted) attach(); },5000);
        retry.unref();
        return;
      }
      if (wasMissing) wake();
      const observer=watch(root,{recursive:true,persistent:false,signal},(_,name)=>{
        if (signal.aborted || (name && (!/\.jsonl?$/.test(name) || isDeniedPath(name)))) return;
        clearTimeout(timer);
        timer=setTimeout(()=>{ if(!signal.aborted) wake(); },900);
        timer.unref();
      });
      observer.on('error',()=>observer.close());
    }).catch(()=>{ /* periodic poll handles inaccessible or missing sources */ });
    attach();
  }
}
