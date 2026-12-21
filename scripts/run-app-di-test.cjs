const { spawnSync } = require('node:child_process');

if (!process.env.APP_DI_TEST_DATABASE_URL) {
  console.error(
    'Set APP_DI_TEST_DATABASE_URL to a local PostgreSQL *_test database.',
  );
  process.exitCode = 1;
} else {
  const result = spawnSync(
    process.execPath,
    [
      require.resolve('jest/bin/jest'),
      '--config',
      './test/jest-integration.json',
      '--runInBand',
      '--runTestsByPath',
      'test/app-di.integration.spec.ts',
      ...process.argv.slice(2),
    ],
    { stdio: 'inherit' },
  );
  if (result.error) console.error(result.error);
  process.exitCode = result.status ?? 1;
}
