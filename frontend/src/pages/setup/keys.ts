/** Makes the encryption and push keys, with empty places for the rest; never overwrites the file. The same keys as in docs/SETUP-FOR-CLAUDE.md. */
export function keysCommand(travel: boolean): string {
  const blanks = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', ...(travel ? ['GOOGLE_MAPS_API_KEY'] : []), 'ALLOWED_ACCOUNTS'].map((k) => `${k}:''`).join(',');
  return `node -e "const c=require('crypto'),k=()=>c.randomBytes(32).toString('base64'),{publicKey:p,privateKey:q}=c.generateKeyPairSync('ec',{namedCurve:'P-256'}),j=p.export({format:'jwk'}),s={${blanks},VAPID_SUBJECT:'mailto:',MASTER_KEYS:JSON.stringify({1:k()}),LOOKUP_KEY:k(),VAPID_PUBLIC_KEY:Buffer.concat([Buffer.from([4]),Buffer.from(j.x,'base64url'),Buffer.from(j.y,'base64url')]).toString('base64url'),VAPID_PRIVATE_KEY:q.export({format:'der',type:'pkcs8'}).toString('base64url')};require('fs').writeFileSync('secrets.backup.local',JSON.stringify(s,null,2),{flag:'wx'})"`;
}
