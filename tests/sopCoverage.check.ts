/**
 * SOP COVERAGE CHECK — no module and no page guide may ship undocumented.
 *
 * Run: node -r ts-node/register tests/sopCoverage.check.ts (no DB needed)
 *
 * Guards, read straight from the frontend source texts:
 *   1. every SOP document has complete, valid change-control metadata;
 *   2. every page guide referenced by an SOP still exists in the help registry;
 *   3. every page guide in the help registry is covered by an SOP (except the
 *      sign-in and dashboard guides, which are not procedures);
 *   4. every module group in the navigation has at least one SOP document.
 *
 * This is the process control behind the SOP Library: add a module or a guide
 * without documenting it and the check fails.
 */
import fs from 'fs';
import path from 'path';

const read = (rel: string) =>
  fs.readFileSync(path.resolve(__dirname, '../../erpfront/src', rel), 'utf8').replace(/\r\n/g, '\n');

const sopSrc = read('sop/registry.ts');
const helpSrc = read('help/registry.ts');
const modulesSrc = read('config/modules.ts');

let failures = 0;
let checks = 0;

function ok(condition: boolean, label: string, detail?: string) {
  checks += 1;
  if (!condition) {
    failures += 1;
    console.error(`FAIL  ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

/** Documents: id + body text of each object in SOP_DOCS. */
const docsArray = sopSrc.slice(
  sopSrc.indexOf('export const SOP_DOCS: SopDoc[] = ['),
  sopSrc.indexOf('/** Documents a role may read'),
);
const docs = [...docsArray.matchAll(/\n {2}\{\n {4}id: '([^']+)'([\s\S]*?)\n {2}\},/g)].map((m) => ({
  id: m[1],
  body: m[2],
}));

/** Small string constants declared in the registry (shared dates etc.). */
const stringConstants = new Map<string, string>();
for (const m of sopSrc.matchAll(/const ([A-Z][A-Z0-9_]*) = '([^']+)';/g)) {
  stringConstants.set(m[1], m[2]);
}

/** Resolve an ISO literal or a declared constant name to its value. */
const resolveString = (raw?: string): string => {
  if (!raw) return '';
  const literal = raw.trim().match(/^'([^']+)'$/);
  if (literal) return literal[1];
  return stringConstants.get(raw.trim()) ?? '';
};

ok(docs.length > 0, 'SOP registry contains documents');

const codes: string[] = [];
const ids: string[] = [];
const moduleIds: string[] = [];
const coveredGuides = new Set<string>();

for (const doc of docs) {
  const code = doc.body.match(/code: '([^']+)'/)?.[1] ?? '';
  const moduleId = doc.body.match(/moduleId: '([^']+)'/)?.[1] ?? '';
  const version = doc.body.match(/version: '([^']+)'/)?.[1] ?? '';
  const effective = resolveString(doc.body.match(/effectiveDate: ([^,\n]+)/)?.[1]);
  const review = resolveString(doc.body.match(/reviewDate: ([^,\n]+)/)?.[1]);
  const owner = doc.body.match(/ownerRole: '([^']+)'/)?.[1] ?? '';
  const guideIds = (doc.body.match(/guideIds: \[([^\]]*)\]/)?.[1] ?? '')
    .split(',')
    .map((s) => s.trim().replace(/^'|'$/g, ''))
    .filter(Boolean);
  const revisions = doc.body.match(/revisions: \[([\s\S]*?)\n {4}\],/)?.[1] ?? '';
  const revisionCount = (revisions.match(/\{ version: '/g) || []).length;

  ok(/^SOP-[A-Z]{2,4}-\d{3}$/.test(code), `document ${doc.id}: controlled code`, code || '(missing)');
  ok(/^\d+\.\d+$/.test(version), `document ${doc.id}: version format`, version || '(missing)');
  ok(/^\d{4}-\d{2}-\d{2}$/.test(effective), `document ${doc.id}: effective date`, effective || '(missing)');
  ok(/^\d{4}-\d{2}-\d{2}$/.test(review), `document ${doc.id}: review date`, review || '(missing)');
  ok(effective < review, `document ${doc.id}: review date is after the effective date`);
  ok(owner.length > 0, `document ${doc.id}: named procedure owner`);
  ok(revisionCount >= 1, `document ${doc.id}: revision history recorded`);
  ok(moduleId.length > 0, `document ${doc.id}: module assigned`);
  ok(doc.body.includes('escalation:'), `document ${doc.id}: escalation route`);

  for (const guideId of guideIds) {
    coveredGuides.add(guideId);
    ok(helpSrc.includes(`id: '${guideId}'`), `document ${doc.id}: guide "${guideId}" exists`);
  }

  codes.push(code);
  ids.push(doc.id);
  moduleIds.push(moduleId);
}

ok(new Set(codes).size === codes.length, 'document codes are unique', codes.join(', '));
ok(new Set(ids).size === ids.length, 'document ids are unique', ids.join(', '));

/** Page guides declared in the help registry. */
const guidesArray = helpSrc.slice(
  helpSrc.indexOf('const GUIDES: PageGuide[] = ['),
  helpSrc.indexOf('// GUIDED TOURS'),
);
const guideIds = [...guidesArray.matchAll(/\n {4}id: '([^']+)'/g)].map((m) => m[1]);
const NOT_A_PROCEDURE = ['login', 'dashboard'];

ok(guideIds.length > 0, 'help registry contains page guides');

for (const guideId of guideIds) {
  if (NOT_A_PROCEDURE.includes(guideId)) continue;
  ok(coveredGuides.has(guideId), `page guide "${guideId}" is covered by an SOP`);
}

/** Module groups from the navigation configuration. */
const groupsArray = modulesSrc.slice(
  modulesSrc.indexOf('export const MODULE_GROUPS: ModuleGroup[] = ['),
  modulesSrc.indexOf('const ALL_ROLES'),
);
const groupIds = [...groupsArray.matchAll(/\n {4}id: '([^']+)'/g)].map((m) => m[1]);
const VIRTUAL_MODULES = ['guard']; // guard portal has no admin module group

ok(groupIds.length > 0, 'module groups parsed');

for (const groupId of groupIds) {
  if (VIRTUAL_MODULES.includes(groupId)) continue;
  ok(moduleIds.includes(groupId), `module "${groupId}" has an SOP document`);
}

console.log(
  `\nSOP coverage: ${docs.length} documents · ${guideIds.length} page guides · ${groupIds.length} module groups`,
);
console.log(failures === 0 ? `ALL ${checks} CHECKS PASSED` : `${failures} of ${checks} checks FAILED`);

process.exit(failures === 0 ? 0 : 1);
