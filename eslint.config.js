// @ts-check
import antfu from '@antfu/eslint-config'

export default antfu(
  {
    unocss: true,
    formatters: true,
    ignores: [
      'design/**',
      // Verbatim device exports — reformatting them would defeat the point
      // of testing the importer against a real-world file.
      'test/fixtures/**',
    ],
  },
  {
    rules: {
      // Pure layout preference that arrived with config v10 — ~900 reflows of
      // working code for no gain.
      'antfu/reasonable-newline': 'off',
    },
  },
  {
    // Would dictate pnpm install policy; that is not a linter's call.
    files: ['pnpm-workspace.yaml'],
    rules: { 'pnpm/yaml-enforce-settings': 'off' },
  },
  {
    // Command-line checks: they print and await at the top level by design.
    files: ['test/e2e/**', 'scripts/**'],
    rules: { 'no-console': 'off', 'antfu/no-top-level-await': 'off' },
  },
)
