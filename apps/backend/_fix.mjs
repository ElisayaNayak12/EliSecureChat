import fs from "fs";
export function edit(f, pairs){ let s=fs.readFileSync(f,"utf8").replace(/\r\n/g,"\n"); for(const [a,b] of pairs){ if(!s.includes(a)) throw new Error(f+" MISS: "+a.slice(0,90)); s=s.replace(a,()=>b);} fs.writeFileSync(f,s); }
