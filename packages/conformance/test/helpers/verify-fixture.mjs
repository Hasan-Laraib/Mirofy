// The files and model the verify tests read (rows 6.113 onward). Line numbers
// the tests cite are these files' lines; keep them exactly.

const lines = (...rows) => `${rows.join('\n')}\n`;

export const ARCHITECTURE_MD = lines(
  '# Architecture',
  '',
  'How the shop fits together.',
  '',
  '```mermaid',
  'flowchart LR',
  '  web[Web] --> api[API]',
  '  api --> store[(Stores)]',
  '  store --> api',
  '  web --> store',
  '  api -.- util',
  '  Browser((Browser)) --> web',
  '  util --> store',
  '  api --o store',
  '  classDef hot fill:#f96',
  '```',
  '',
  '```mermaid',
  'sequenceDiagram',
  '  web->>api: GET /cart',
  '```',
);

export const VERIFY_FILES = {
  'package.json': '{"name": "shop", "private": true}\n',
  'src/web/app.js': "import { handle } from '../api/routes.js';\n",
  'src/api/routes.js': lines(
    "import { save } from '../store/repo.js';",
    "import { log } from '../util/log.js';",
    'export const handle = () => save(log);',
  ),
  'src/store/repo.js': lines("import { log } from '../util/log.js';", 'export const save = () => log();'),
  'src/util/log.js': 'export const log = () => {};\n',
  'scripts/util/fmt.js': "import { log } from '../../src/util/log.js';\n",
  'docs/architecture.md': ARCHITECTURE_MD,
};

export const MAPPING = { schemaVersion: 1, boxes: { util: 'src/util', Browser: null } };

const moduleOf = (id) => ({
  id, kind: 'module', labels: [id.split('/').at(-1)], metadata: { modulePath: id },
});

/** A model with no scan behind it: the components matching reads. */
export const SYNTHETIC_MODEL = {
  components: [
    moduleOf('src/web'),
    moduleOf('src/api'),
    moduleOf('src/store'),
    moduleOf('src/util'),
    moduleOf('scripts/util'),
    { id: '@shop/billing', kind: 'package', labels: ['billing'], sources: [{ path: 'packages/billing-svc/package.json' }] },
    { id: 'node:react', kind: 'external', labels: ['react'] },
  ],
  relationships: [],
};
