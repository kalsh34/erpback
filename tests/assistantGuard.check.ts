/* eslint-disable no-console */
import assert from 'assert';
import { UserRole } from '../src/types';
import {
  QUERY_LIMITS,
  allowedCollectionsFor,
  isCollectionAllowed,
  validatePipeline,
} from '../src/modules/assistant/queryGuard';

/**
 * Guard-only checks for the AI assistant. No database and no LLM key are
 * needed: these prove that a write pipeline can never reach MongoDB, that the
 * role scoping holds, and that results are always bounded.
 */

let failures = 0;
const check = (name: string, run: () => void) => {
  try {
    run();
    console.log(`PASS ${name}`);
  } catch (error) {
    failures += 1;
    console.log(`FAIL ${name}: ${(error as Error).message}`);
  }
};

const rejects = (role: UserRole, collection: string, pipeline: unknown) =>
  assert.throws(
    () => validatePipeline(role, collection, pipeline),
    (error: unknown) => Boolean((error as Error)?.message),
    'expected the guard to reject this pipeline',
  );

check('$out is rejected', () => {
  rejects(UserRole.SUPER_ADMIN, 'users', [{ $match: {} }, { $out: 'stolen' }]);
});

check('$merge is rejected', () => {
  rejects(UserRole.SUPER_ADMIN, 'users', [{ $merge: { into: 'users' } }]);
});

check('$where is rejected', () => {
  rejects(UserRole.SUPER_ADMIN, 'users', [{ $match: { $where: 'this.isActive' } }]);
});

check('$function is rejected inside $addFields', () => {
  rejects(UserRole.SUPER_ADMIN, 'users', [
    { $addFields: { x: { $function: { body: 'return 1', args: [], lang: 'js' } } } },
  ]);
});

check('$lookup into a forbidden collection is rejected', () => {
  rejects(UserRole.OPERATIONS, 'employees', [
    { $lookup: { from: 'guardpayrollrecords', localField: '_id', foreignField: 'employeeId', as: 'p' } },
  ]);
});

check('GUARD role cannot read anything', () => {
  assert.deepStrictEqual(allowedCollectionsFor(UserRole.GUARD), []);
  rejects(UserRole.GUARD, 'users', [{ $match: {} }]);
});

check('unknown collection names are rejected', () => {
  rejects(UserRole.SUPER_ADMIN, 'system.profile', [{ $match: {} }]);
});

check('role scoping holds for operations and finance', () => {
  assert.strictEqual(isCollectionAllowed(UserRole.OPERATIONS, 'sites'), true);
  assert.strictEqual(isCollectionAllowed(UserRole.OPERATIONS, 'guardpayrollrecords'), false);
  assert.strictEqual(isCollectionAllowed(UserRole.FINANCE_OFFICER, 'guardpayrollrecords'), true);
  assert.strictEqual(isCollectionAllowed(UserRole.FINANCE_OFFICER, 'products'), true);
  assert.strictEqual(isCollectionAllowed(UserRole.CEO, 'users'), true);
});

check('a plain pipeline gets a safety $limit appended', () => {
  const stages = validatePipeline(UserRole.SUPER_ADMIN, 'users', [{ $match: { isActive: true } }]);
  assert.deepStrictEqual(stages[stages.length - 1], { $limit: QUERY_LIMITS.maxLimit });
});

check('an oversized $limit is clamped', () => {
  const stages = validatePipeline(UserRole.SUPER_ADMIN, 'users', [
    { $match: {} },
    { $limit: 5000 },
  ]);
  assert.deepStrictEqual(stages[1], { $limit: QUERY_LIMITS.maxLimit });
});

check('too many stages are rejected', () => {
  const pipeline = Array.from({ length: QUERY_LIMITS.maxStages + 1 }, () => ({ $match: {} }));
  rejects(UserRole.SUPER_ADMIN, 'users', pipeline);
});

check('$count pipelines are accepted', () => {
  const stages = validatePipeline(UserRole.SUPER_ADMIN, 'users', [
    { $match: { isActive: true } },
    { $count: 'activeUsers' },
  ]);
  assert.strictEqual(stages.length, 2);
});

if (failures > 0) {
  console.log(`\n${failures} assistant guard check(s) failed`);
  process.exit(1);
}

console.log('\nAll assistant guard checks passed');
