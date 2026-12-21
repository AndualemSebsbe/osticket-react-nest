import fs from 'fs';
const p = 'src/pages/admin/AdminSystemLogsPage.tsx';
let s = fs.readFileSync(p, 'utf8');
s = s.replace("  const body = details.body", "  const body: any = details.body as any");
s = s.replace("  const body = details.body", "  const body: any = details.body as any");
s = s.replace(
  "(typeof body === 'object' && body && body.name && String(body.name)) ||",
  "(typeof body === 'object' && body && (body as any).name && String((body as any).name)) ||"
);
s = s.replace(
  "if ((method === 'PATCH' || method === 'PUT') && /tickets\\//.test(p) && (body?.assigneeId || body?.staffId || body?.teamId))",
  "if ((method === 'PATCH' || method === 'PUT') && /tickets\\//.test(p) && ((body as any)?.assigneeId || (body as any)?.staffId || (body as any)?.teamId))"
);
s = s.replace(
  "if ((method === 'PATCH' || method === 'PUT') && /tickets\\//.test(p) && (body?.status || body?.statusId))",
  "if ((method === 'PATCH' || method === 'PUT') && /tickets\\//.test(p) && ((body as any)?.status || (body as any)?.statusId))"
);
fs.writeFileSync(p, s);
console.log('ok');
