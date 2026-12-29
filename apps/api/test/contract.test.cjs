const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Prisma } = require('@prisma/client');
const protocol = require('@lume/protocol');

/** The database and the contract each write these down. Nothing else compares them. */
test('every list of values is the same in the database and in the contract', () => {
  const pairs = {
    Plan: protocol.planSchema,
    OrganizationRole: protocol.organizationRoleSchema,
    SessionStatus: protocol.sessionStatusSchema,
    SessionOutcome: protocol.sessionOutcomeSchema,
    SessionActor: protocol.sessionActorSchema,
    SessionEventKind: protocol.sessionEventKindSchema,
  };
  const onlyInTheDatabase = ['SessionSource'];
  const { enums } = Prisma.dmmf.datamodel;
  assert.deepEqual(
    enums.map(({ name }) => name).sort(),
    [...Object.keys(pairs), ...onlyInTheDatabase].sort(),
  );
  for (const [name, schema] of Object.entries(pairs)) {
    const { values } = enums.find((item) => item.name === name);
    assert.deepEqual(
      values.map((value) => value.name),
      schema.options,
      name,
    );
  }
});
