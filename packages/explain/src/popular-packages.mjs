// Well-known package names, the targets a look-alike is measured against.
//
// Built 2027-01-01. Method: names chosen from well-known packages, then each
// confirmed to exist by a one-time registry read during the build
// (registry.npmjs.org/<name>, pypi.org/pypi/<name>/json, 4 at a time, 10 s
// timeout). A name that did not resolve, or that npm holds only as a security
// placeholder, was dropped. Kept: 1384 npm, 1013 PyPI.
// Nothing here is fetched at run time.
//
// PyPI names are written as the registry displays them, lower-cased; the set
// also holds each one's normalised spelling (runs of - _ . as one -), which
// the registry treats as the same project, and the _ and . spellings that
// widely used projects are written with in their own metadata and docs.

const NPM = `
@11ty/eleventy @actions/core @actions/exec @actions/github @actions/io @actions/tool-cache @angular/animations
@angular/cdk @angular/cli @angular/common @angular/compiler @angular/compiler-cli @angular/core @angular/forms
@angular/material @angular/platform-browser @angular/platform-browser-dynamic @angular/router @ant-design/icons
@apollo/client @apollo/server @astrojs/react @auth/core @aws-sdk/client-dynamodb @aws-sdk/client-lambda
@aws-sdk/client-s3 @aws-sdk/client-ses @aws-sdk/client-sns @aws-sdk/client-sqs @aws-sdk/credential-providers
@aws-sdk/lib-dynamodb @aws-sdk/s3-request-presigner @azure/identity @azure/storage-blob @babel/cli
@babel/code-frame @babel/core @babel/eslint-parser @babel/generator @babel/helper-plugin-utils @babel/node
@babel/parser @babel/plugin-proposal-class-properties @babel/plugin-proposal-decorators
@babel/plugin-proposal-object-rest-spread @babel/plugin-syntax-dynamic-import @babel/plugin-transform-runtime
@babel/polyfill @babel/preset-env @babel/preset-react @babel/preset-typescript @babel/register @babel/runtime
@babel/template @babel/traverse @babel/types @biomejs/biome @capacitor/cli @capacitor/core @chakra-ui/react
@changesets/cli @clack/prompts @cloudflare/workers-types @codemirror/state @codemirror/view @commitlint/cli
@commitlint/config-conventional @dnd-kit/core @dnd-kit/sortable @docusaurus/core @elastic/elasticsearch
@electron-forge/cli @emotion/css @emotion/react @emotion/styled @eslint/eslintrc @eslint/js @faker-js/faker
@fastify/cors @fastify/static @fastify/swagger @floating-ui/dom @floating-ui/react @formatjs/intl
@formkit/auto-animate @fortawesome/fontawesome-svg-core @fortawesome/free-solid-svg-icons
@fortawesome/react-fontawesome @google-cloud/bigquery @google-cloud/firestore @google-cloud/pubsub
@google-cloud/storage @googlemaps/js-api-loader @graphql-codegen/cli @graphql-tools/schema @grpc/grpc-js
@grpc/proto-loader @hapi/boom @hapi/hapi @hapi/joi @headlessui/react @heroicons/react @hookform/resolvers
@huggingface/inference @iarna/toml @ionic/angular @ionic/react @jest/core @jest/globals @jest/types @koa/router
@langchain/core @langchain/openai @mantine/core @mantine/hooks @material-ui/core @material-ui/icons
@mdx-js/loader @mdx-js/react @mikro-orm/core @modelcontextprotocol/sdk @monaco-editor/react @msgpack/msgpack
@mui/icons-material @mui/lab @mui/material @mui/x-data-grid @mui/x-date-pickers @nestjs/cli @nestjs/common
@nestjs/config @nestjs/core @nestjs/jwt @nestjs/mongoose @nestjs/passport @nestjs/platform-express
@nestjs/swagger @nestjs/testing @nestjs/typeorm @next/bundle-analyzer @next/font @next/mdx
@ng-bootstrap/ng-bootstrap @ngrx/effects @ngrx/store @nivo/core @oclif/core @octokit/core @octokit/rest
@openapitools/openapi-generator-cli @opentelemetry/api @opentelemetry/sdk-node @opentelemetry/sdk-trace-node
@openzeppelin/contracts @pinecone-database/pinecone @playwright/test @popperjs/core @prisma/client
@radix-ui/react-checkbox @radix-ui/react-dialog @radix-ui/react-dropdown-menu @radix-ui/react-label
@radix-ui/react-popover @radix-ui/react-select @radix-ui/react-slot @radix-ui/react-tabs @radix-ui/react-toast
@radix-ui/react-tooltip @react-native-async-storage/async-storage @react-native-community/netinfo
@react-navigation/bottom-tabs @react-navigation/native @react-navigation/stack @react-pdf/renderer
@react-spring/web @react-three/drei @react-three/fiber @reduxjs/toolkit @remix-run/dev @remix-run/node
@remix-run/react @rollup/plugin-alias @rollup/plugin-babel @rollup/plugin-commonjs @rollup/plugin-json
@rollup/plugin-node-resolve @rollup/plugin-replace @rollup/plugin-terser @rollup/plugin-typescript
@rollup/pluginutils @sanity/client @segment/analytics-next @sendgrid/mail @sentry/browser @sentry/nextjs
@sentry/node @sentry/react @slack/bolt @slack/web-api @solana/web3.js @stencil/core @stitches/react
@storybook/addon-actions @storybook/addon-docs @storybook/addon-essentials @storybook/addon-interactions
@storybook/addon-links @storybook/react @storybook/react-vite @storybook/vue3 @supabase/supabase-js
@sveltejs/adapter-auto @sveltejs/kit @sveltejs/vite-plugin-svelte @svgr/core @svgr/webpack @swc/cli @swc/core
@swc/helpers @swc/jest @tabler/icons-react @tailwindcss/forms @tailwindcss/postcss @tailwindcss/typography
@tailwindcss/vite @tanstack/react-query @tanstack/react-router @tanstack/react-table @tanstack/react-virtual
@tanstack/vue-query @tauri-apps/api @tauri-apps/cli @testing-library/dom @testing-library/jest-dom
@testing-library/react @testing-library/react-native @testing-library/user-event @testing-library/vue
@tippyjs/react @tiptap/core @tiptap/react @tiptap/starter-kit @trpc/client @trpc/next @trpc/react-query
@trpc/server @tsconfig/node20 @tsconfig/strictest @types/bcrypt @types/body-parser @types/chai
@types/cookie-parser @types/cors @types/debug @types/express @types/fs-extra @types/glob @types/inquirer
@types/jest @types/js-yaml @types/jsonwebtoken @types/lodash @types/mocha @types/morgan @types/multer
@types/node @types/nodemailer @types/passport @types/pg @types/react @types/react-dom @types/semver
@types/sinon @types/supertest @types/uuid @types/ws @types/yargs @typescript-eslint/eslint-plugin
@typescript-eslint/parser @typescript-eslint/utils @vanilla-extract/css @vercel/analytics @vitejs/plugin-react
@vitejs/plugin-react-swc @vitejs/plugin-vue @vitest/coverage-istanbul @vitest/coverage-v8 @vitest/ui
@vue/compiler-sfc @vue/test-utils @vueuse/core @wdio/cli @xmldom/xmldom @xstate/react accepts accounting acorn
acorn-walk adm-zip ag-grid-community ag-grid-react agenda agent-base agentkeepalive ahooks ai ajv ajv-formats
ajv-keywords algoliasearch alpinejs amqplib animate.css animejs ansi-colors ansi-regex ansi-styles
ant-design-vue antd aos apexcharts apollo-client apollo-server apollo-server-express appium archiver arg argon2
artillery ast-types astro async async-retry autocannon autoprefixer ava avsc aws-cdk aws-cdk-lib aws-lambda
aws-sdk axios babel-core babel-eslint babel-jest babel-loader babel-plugin-macros babel-plugin-module-resolver
babel-plugin-styled-components babylonjs backbone bcrypt bcryptjs bee-queue benchmark bent better-sqlite3
big.js bignumber.js bindings bitcoinjs-lib bluebird bn.js body-parser bookshelf bootstrap bottleneck boxen
braintree browser-sync browserify browserslist bson buffer bull bullmq bulma bun bunyan bwip-js c8 cac
cache-loader cache-manager camelcase caniuse-lite canvas cassandra-driver casual cbor cesium chai
chai-as-promised chai-http chalk chance change-case chart.js cheerio chokidar chromadb chrono-node ckeditor4
class-transformer class-validator class-variance-authority classnames clean-webpack-plugin cli-progress
cli-spinners cli-table3 clone clone-deep clsx cmdk co codecov codemirror color-convert color-name colorette
colors commander commitizen commitlint compressing compression compression-webpack-plugin concat-stream
concurrently config connect connect-history-api-fallback connect-redis consola constructs content-disposition
content-type contentful convict cookie cookie-parser cookie-session copy-webpack-plugin copyfiles cordova
core-js corepack cors cosmiconfig couchbase coveralls cp-file cpy cron cross-env cross-fetch cross-spawn
crypto-browserify crypto-js css-loader css-minimizer-webpack-plugin cssnano csurf csv-parse csv-parser
csv-stringify csvtojson cuid currency.js cypress cytoscape cz-conventional-changelog d3 d3-array d3-scale
d3-selection d3-shape daisyui datatables.net date-fns date-fns-tz dayjs dd-trace debug decamelize decimal.js
decompress deep-equal deepmerge del delay depcheck dequal detect-libc detect-port detox devalue dexie
discord.js documentation docusaurus dom-to-image dompurify dot-prop dotenv dotenv-cli dotenv-expand downshift
draft-js drizzle-kit drizzle-orm duplexify echarts echarts-for-react effect electron electron-builder
electron-store electron-updater element-plus element-ui elliptic elysia ember-source embla-carousel-react
emotion end-of-stream engine.io enquirer entities env-cmd enzyme enzyme-adapter-react-16 es-toolkit esbuild
esbuild-register escape-html escape-string-regexp escodegen eslint eslint-config-airbnb
eslint-config-airbnb-base eslint-config-airbnb-typescript eslint-config-next eslint-config-prettier
eslint-config-react-app eslint-config-standard eslint-import-resolver-typescript eslint-plugin-cypress
eslint-plugin-import eslint-plugin-jest eslint-plugin-jsdoc eslint-plugin-jsx-a11y eslint-plugin-n
eslint-plugin-node eslint-plugin-prettier eslint-plugin-promise eslint-plugin-react eslint-plugin-react-hooks
eslint-plugin-react-refresh eslint-plugin-security eslint-plugin-simple-import-sort eslint-plugin-svelte
eslint-plugin-tailwindcss eslint-plugin-testing-library eslint-plugin-unicorn eslint-plugin-unused-imports
eslint-plugin-vue eslint-scope eslint-utils eslint-visitor-keys eslint-webpack-plugin espree esprima estraverse
estree-walker etag ethers eventemitter3 events exceljs execa expo expo-router expo-status-bar
exponential-backoff express express-async-errors express-fileupload express-handlebars express-rate-limit
express-session express-validator extend fabric faker fast-csv fast-deep-equal fast-glob
fast-json-stable-stringify fast-xml-parser fastify fastify-plugin feather-icons ffi-napi figlet figures
file-loader file-type final-form finalhandler find-cache-dir find-up firebase firebase-admin firebase-functions
firebase-tools flat flatted flexsearch fluent-ffmpeg focus-trap-react follow-redirects font-awesome forever
fork-ts-checker-webpack-plugin form-data formdata-node formik foundation-sites fp-ts fraction.js framer-motion
fresh front-matter fs-extra fuse.js gatsby geist get-port get-value glob globals globby gm google-auth-library
google-protobuf googleapis got graceful-fs gradient-string graphql graphql-request graphql-tag graphql-tools
gray-matter grpc gsap h3 hammerjs handsontable hapi happy-dom hardhat has-flag hash.js he helmet hexo
highcharts highlight.js hono html-entities html-to-image html-webpack-plugin html2canvas htmlparser2 htmx.org
http-errors http-proxy http-proxy-agent http-proxy-middleware http-server https-proxy-agent humanize-duration
husky i18next i18next-browser-languagedetector i18next-http-backend iconv-lite idb image-size imagemin immer
immutable inflection inflight inherits ini ink input-otp inquirer interactjs intersection-observer io-ts
ioredis iron-session is-email isequal isomorphic-dompurify isomorphic-fetch isomorphic-unfetch istanbul
istanbul-lib-coverage jasmine jasmine-core jest jest-circus jest-cli jest-diff jest-environment-jsdom
jest-environment-node jest-junit jest-mock jest-watch-typeahead jimp joi jose jotai jquery jquery-ui js-cookie
js-yaml jschardet jscodeshift jsdoc jsdom jshint json-stringify-safe json5 jsonc-parser jsonwebtoken jspdf jsqr
jszip just-debounce-it jwt-decode kafkajs karma karma-chrome-launcher karma-jasmine karma-webpack keen-slider
keyv kill-port kleur knex knip koa koa-bodyparser koa-router konva ky langchain lazy.js leaflet lefthook lerna
less less-loader level lexical libphonenumber-js light-server limiter linaria lint-staged listr listr2 lit
lit-element lit-html live-server llamaindex localforage lodash lodash-es lodash.camelcase lodash.clonedeep
lodash.debounce lodash.get lodash.isequal lodash.kebabcase lodash.merge lodash.omit lodash.pick lodash.set
lodash.throttle lodash.uniq log-symbols log-update log4js loglevel long loopback lottie-web lowdb lru-cache
lucia lucide lucide-react lunr luxon madge magic-string magicast mailgun.js make-dir mapbox-gl maplibre-gl
mariadb markdown-it marked match-sorter materialize-css mathjs md5 mdast-util-from-markdown meilisearch
memcached meow merge merge-deep mermaid method-override metro-react-native-babel-preset micro microbundle
micromark micromatch mikro-orm mime mime-db mime-types mini-css-extract-plugin minimatch minimist mitt mixpanel
mkdirp mobx mobx-react mobx-react-lite mocha moment moment-timezone monaco-editor mongodb mongoose morgan
motion mqtt ms msgpack-lite mssql msw multer mysql mysql2 nan nano nanoevents nanoid nativewind nedb needle
negotiator neo4j-driver netlify-cli neverthrow newrelic next next-auth next-i18next next-intl next-seo
next-sitemap next-themes nextra nexus ng-bootstrap nightwatch nitropack nock node-abi node-addon-api node-cache
node-cron node-fetch node-forge node-gyp node-gyp-build node-sass node-schedule node-telegram-bot-api
nodemailer nodemon nookies normalize.css np npm npm-check-updates npm-run-all npmlog nprogress npx numeral nuxt
nx nyc oauth object-assign object-hash objection oclif ol on-finished once only-allow open openai openapi-types
openapi-typescript openid-client opn ora oracledb os-browserify otplib p-debounce p-limit p-locate p-map
p-queue p-retry p-timeout pako papaparse paper parcel parse5 parseurl passport passport-github2
passport-google-oauth20 passport-jwt passport-local patch-package path-browserify path-to-regexp pdf-lib
pdfjs-dist pdfkit pg pg-hstore pg-pool pg-promise phaser phin picocolors picomatch pinia pino pino-http
pino-pretty pixi.js pkg-dir playwright playwright-core plotly.js pluralize pm2 pnpm polka popper.js portfinder
postcss postcss-cli postcss-import postcss-loader postcss-nested postcss-preset-env postcss-scss
postcss-selector-parser postcss-value-parser posthog-js postmark pouchdb pre-commit preact
preact-render-to-string prebuild-install prettier prettier-plugin-organize-imports prettier-plugin-tailwindcss
pretty-ms primeng primereact prisma prismjs probot process prom-client prompts properties-reader
prosemirror-state prosemirror-view protobufjs protractor proxy-agent psl pump pumpify punycode puppeteer
puppeteer-core q qrcode qs quasar query-string quick-lru quill radash rambda ramda random-js range-parser
raw-loader rc react react-apexcharts react-beautiful-dnd react-bootstrap react-chartjs-2 react-color
react-cookie react-copy-to-clipboard react-datepicker react-day-picker react-device-detect react-dnd
react-dnd-html5-backend react-dom react-draggable react-dropzone react-error-boundary react-final-form
react-focus-lock react-ga4 react-grid-layout react-helmet react-helmet-async react-hook-form react-hot-toast
react-i18next react-icons react-intersection-observer react-intl react-konva react-lazyload react-leaflet
react-loading-skeleton react-markdown react-modal react-native react-native-gesture-handler
react-native-reanimated react-native-safe-area-context react-native-screens react-native-svg
react-native-vector-icons react-native-web react-pdf react-popper react-query react-quill react-redux
react-resizable react-resizable-panels react-responsive react-router react-router-dom react-select react-slick
react-spinners react-spring react-syntax-highlighter react-table react-test-renderer react-toastify
react-transition-group react-use react-virtualized react-virtuoso react-window reactstrap read-pkg read-pkg-up
readable-stream recast recharts recoil redis redoc redux redux-persist redux-saga redux-thunk
regenerator-runtime rehype rehype-raw rehype-sanitize relay-runtime release-it remark remark-gfm remark-parse
remeda remix request request-promise requirejs reselect resend resize-observer-polyfill response-time restify
retry rfdc rimraf roarr rollup rollup-plugin-dts rollup-plugin-postcss rollup-plugin-terser
rollup-plugin-visualizer rxjs safe-buffer safe-stable-stringify safer-buffer sails sanitize-html sass
sass-loader sax seedrandom selenium-webdriver semantic-release semantic-ui-react semver send sequelize
sequelize-cli serialize-javascript serve serve-favicon serve-index serve-static serverless serverless-http
serverless-offline set-value sha.js sharp shelljs shiki shortid showdown signal-exit signale simple-git-hooks
sinon sinon-chai sirv sirv-cli slate slate-react slice-ansi slick-carousel slug slugify socket.io
socket.io-client sockjs sockjs-client socks-proxy-agent solid-js sonner sortablejs source-map source-map-loader
source-map-support speakeasy split2 sqlite3 standard standard-version statuses storybook stream-browserify
string-width strip-ansi stripe style-loader styled-components styled-jsx stylelint stylelint-config-standard
stylus superagent superjson superstruct supertest supports-color svelte svelte-check svg-inline-loader svgo
swagger-jsdoc swagger-ui-express swagger-ui-react swc-loader swiper swr syncpack systemjs tailwind-merge
tailwindcss tap tape tar tar-fs tar-stream tedious telegraf temp-dir tempy terser-webpack-plugin testcafe
thread-loader three thrift through through2 thunkify timeago.js tiny-emitter tinymce tippy.js tmp toml
tough-cookie traverse truffle ts-essentials ts-jest ts-loader ts-morph ts-node ts-node-dev ts-pattern
tsconfig-paths tsdown tslib tslint tsup tsx turbo turndown tweetnacl twilio type-fest type-graphql type-is
typedoc typeorm typescript typescript-eslint ulid unbuild underscore undici unified universal-cookie unocss
unzipper update-notifier url-loader url-parse urql usehooks-ts util-deprecate utility-types uuid valibot
validator valtio vaul vee-validate vercel verdaccio vhost victory viem vis-network vite vite-node
vite-plugin-dts vite-plugin-pwa vite-plugin-svgr vite-tsconfig-paths vitepress vitest vorpal vue vue-i18n
vue-loader vue-router vue-template-compiler vuepress vuetify vuex wagmi wait-on watchify waterline web-vitals
web3 webdriverio webpack webpack-bundle-analyzer webpack-cli webpack-dev-middleware webpack-dev-server
webpack-hot-middleware webpack-merge webpack-node-externals webpack-sources whatwg-fetch whatwg-url which
windicss winston winston-daily-rotate-file workbox-webpack-plugin workbox-window wrangler wrap-ansi wrappy
write-file-atomic ws xlsx xml2js xmlbuilder xmlbuilder2 xmldom xo xss xstate xtend xterm yaml yargs
yargs-parser yarn yauzl yazl yup zod zone.js zustand zx
`;

const PYPI = `
accelerate acme aio-pika aiobotocore aiodns aiofiles aiogram aiohappyeyeballs aiohttp aioitertools aiokafka
aiomysql aiopg aioredis aiosignal aiosqlite airtable-python-wrapper alabaster albumentations alembic
alive-progress altair amqp annotated-types ansible ansible-core anthropic anyio apache-airflow apache-beam
apiflask apischema appdirs apscheduler arcade argcomplete argon2-cffi ariadne arrow arviz asciimatics asgiref
asn1crypto astroid astropy asttokens async-timeout asyncpg atlassian-python-api attrs audioread authlib
autoflake autogen-agentchat autopep8 aws-cdk-lib aws-lambda-powertools aws-sam-translator aws-xray-sdk awscli
awscrt awswrangler azure-common azure-core azure-identity azure-keyvault-secrets azure-mgmt-core
azure-mgmt-resource azure-storage-blob azure-storage-file-datalake babel backcall backoff backtrader bandit
bcrypt beanie beartype beautifulsoup4 behave bidict billiard binaryornot biopython bitsandbytes black bleach
blessed blinker bokeh boltons boto boto3 boto3-stubs botocore bottle bottleneck braintree bs4 bugsnag build
bump2version cachetools camelot-py cartopy cassandra-driver catboost cattrs cbor2 ccxt celery cerberus certbot
certifi cffi cfgv cfn-lint chalice channels channels-redis chardet charset-normalizer check-manifest chromadb
ciso8601 clearml cleo click click-didyoumean click-plugins click-repl clickhouse-connect clickhouse-driver
cloudpickle cloudscraper cmake codespell cohere colorama coloredlogs colorlog comet-ml comm commitizen
commonmark comtypes concurrent-log-handler configargparse configparser confluent-kafka constructs contourpy
cookiecutter coverage crashtest crewai croniter cryptography cssselect cvxpy cx-freeze cx-oracle cycler cython
cytoolz dacite dagster daphne darts dash dash-bootstrap-components dask databases dataclasses-json datadog
datasets datashader dateparser dbt-core ddt ddtrace debugpy decorator deepdiff deepspeed defusedxml delorean
delta-spark deltalake dictdiffer dicttoxml diffusers dill discord.py diskcache distlib distributed distro
django django-allauth django-celery-beat django-celery-results django-ckeditor django-cors-headers
django-crispy-forms django-debug-toolbar django-environ django-extensions django-filter django-import-export
django-model-utils django-mptt django-ninja django-phonenumber-field django-redis django-silk
django-simple-history django-storages django-stubs django-taggit djangorestframework
djangorestframework-simplejwt dnspython docker docker-compose dockerpty docopt docutils dogpile.cache dramatiq
drf-spectacular drf-yasg dspy duckdb dulwich dvc dynaconf easyocr ecdsa editables einops elastic-apm
elasticsearch elasticsearch-dsl email-validator emcee environs et-xmlfile evaluate eventlet exceptiongroup
executing fabric factory-boy faiss-cpu faiss-gpu fake-useragent faker falcon fastapi fasteners fastjsonschema
fastmcp fastparquet feedparser filelock filetype findpython fiona fire flake8 flake8-bugbear flake8-docstrings
flake8-import-order flask flask-admin flask-bcrypt flask-caching flask-cors flask-httpauth flask-jwt-extended
flask-limiter flask-login flask-mail flask-marshmallow flask-migrate flask-restful flask-restx flask-session
flask-socketio flask-sqlalchemy flask-wtf flax flit flit-core flower folium fonttools fpdf fpdf2 freezegun
frozendict frozenlist fsspec funcy furo gensim geopandas geopy gevent gitdb gitignore-parser gitpython glfw
google-api-core google-api-python-client google-auth google-auth-httplib2 google-auth-oauthlib
google-cloud-aiplatform google-cloud-bigquery google-cloud-bigtable google-cloud-core google-cloud-datastore
google-cloud-firestore google-cloud-logging google-cloud-pubsub google-cloud-secret-manager
google-cloud-spanner google-cloud-storage google-crc32c google-genai google-generativeai google-resumable-media
googleapis-common-protos gpiozero gputil gradio graphene graphql-core graphviz great-expectations greenlet groq
grpc-google-iam-v1 grpcio grpcio-status grpcio-tools gspread guidance gunicorn gurobipy h11 h2 h3 h5py halo
hatch hatch-vcs hatchling haystack-ai hiredis holoviews hpack html2text html5lib httpcore httplib2 httpretty
httptools httpx hubspot-api-client huey huggingface-hub humanfriendly humanize hvac hydra-core hypercorn
hyperframe hyperopt hypothesis identify idna ifaddr imageio imagesize imbalanced-learn immutabledict impacket
importlib-metadata inflect inflection influxdb influxdb-client iniconfig inquirer inquirerpy installer
instructor invoke ipaddress ipykernel ipython ipywidgets iso8601 isodate isort itemadapter itemloaders
itsdangerous jaraco.classes jax jaxlib jedi jeepney jinja2 jira jmespath joblib josepy jsonpatch jsonpath-ng
jsonpointer jsonschema jsonschema-specifications jupyter jupyter-client jupyter-console jupyter-core
jupyter-server jupyterlab jupyterlab-server jupyterlab-widgets kafka-python keras keyboard keyring kfp kivy
kiwisolver kombu kubernetes lancedb langchain langchain-community langchain-core langchain-openai
langchain-text-splitters langdetect langgraph langsmith librosa lightgbm lightning limits litellm litestar
llama-index llama-index-core llvmlite localstack-client locust loguru lru-dict luigi lxml mailchimp-marketing
mako manim markdown markdown-it-py markdownify markupsafe marshmallow marshmallow-sqlalchemy matplotlib
matplotlib-inline maturin maya mccabe mcp mdit-py-plugins mdurl mechanize meinheld meson meson-python mistralai
mistune mkdocs mkdocs-material mkdocstrings mkdocstrings-python mlflow mlflow-skinny mock moderngl modin
mongoengine more-itertools moto motor mouse moviepy mpmath msal msal-extensions msgpack msgspec msrest
msrestazure multidict multiprocess mypy mypy-boto3-s3 mypy-extensions mysql-connector-python mysqlclient
myst-parser nats-py nbclient nbconvert nbformat nbsphinx neo4j neptune nest-asyncio netaddr netcdf4 netifaces
networkx newrelic newspaper3k nibabel ninja nltk nodeenv nose nose2 notebook notion-client nox nuitka numba
numexpr numpy numpydoc nvidia-ml-py oauthlib ollama omegaconf onnx onnxruntime open3d openai
opencv-contrib-python opencv-python opencv-python-headless openpyxl opensearch-py openshift opentelemetry-api
opentelemetry-exporter-otlp opentelemetry-instrumentation opentelemetry-proto opentelemetry-sdk
opentelemetry-semantic-conventions optax optuna oracledb ordered-set orderly-set orjson ortools oscrypto
packaging paho-mqtt pandas pandocfilters panel parameterized paramiko parsel parso passlib pathos pathspec
patsy paypalrestsdk pdfminer.six pdfplumber pdm pdoc pdoc3 peewee peft pendulum pep517 pep8-naming pexpect
phonenumbers pickleshare pid pika pillow pinecone pinecone-client pint pip pip-audit pip-tools pipenv pipx
pkginfo plaid-python platformdirs playwright plotly pluggy plumbum pmdarima poetry poetry-core
poetry-plugin-export polars pony portalocker praw pre-commit prefect prettytable progressbar2 prometheus-client
prompt_toolkit propcache prophet protego proto-plus protobuf psutil psycopg psycopg2 psycopg2-binary ptyprocess
pulp pulumi pure-eval py-cpuinfo py2exe py4j pyarrow pyasn1 pyasn1-modules pyautogui pybind11 pycodestyle
pycparser pycrypto pycryptodome pycryptodomex pycurl pydantic pydantic-ai pydantic-settings pydantic_core
pydata-sphinx-theme pydicom pydocstyle pydot pydub pyfiglet pyflakes pygame pygithub pyglet pygments pygsheets
pyhive pyinstaller pyjwt pylama pylint pylint-django pymc pymdown-extensions pymilvus pymongo pymssql pymupdf
pymysql pynacl pynput pyobjc-core pyodbc pyopengl pyopenssl pyotp pyparsing pypdf pypdf2 pyperclip pyproj
pyproject-hooks pyqt5 pyqt6 pyquery pyrabbit pyramid pyright pyrsistent pyserial pyshark pyside2 pyside6
pyspark pytensor pytesseract pytest pytest-aiohttp pytest-asyncio pytest-benchmark pytest-cov pytest-django
pytest-env pytest-flask pytest-forked pytest-html pytest-httpx pytest-lazy-fixture pytest-metadata pytest-mock
pytest-ordering pytest-randomly pytest-repeat pytest-rerunfailures pytest-socket pytest-sugar pytest-timeout
pytest-xdist python-dateutil python-decouple python-docx python-dotenv python-gitlab python-gnupg python-jose
python-json-logger python-magic python-multipart python-nmap python-pptx python-rapidjson python-slugify
python-stdnum python-telegram-bot python-terraform pytorch-lightning pytz pyupgrade pyusb pyvista pywin32
pywin32-ctypes pyyaml pyyaml-env-tag pyzmq qdrant-client qrcode qtconsole qtpy quantlib quart questionary
queuelib radon rasterio ratelimit ray rdkit readability-lxml readme-renderer redis redshift-connector
referencing regex replicate reportlab requests requests-html requests-mock requests-oauthlib requests-toolbelt
resampy responses respx retry retrying rich rich-click robotframework rollbar rpds-py rpi.gpio rq rsa
ruamel.yaml ruamel.yaml.clib ruff s3fs s3transfer safetensors safety sagemaker sanic scapy schedule schema
scikit-build scikit-build-core scikit-image scikit-learn scipy scp scrapy seaborn secretstorage selenium
semantic-kernel send2trash sendgrid sentence-transformers sentencepiece sentry-sdk setuptools setuptools-rust
setuptools-scm sh shapely shellingham shopifyapi shtab simple-salesforce simple-term-menu simplejson simpy six
sktime slack-bolt slack-sdk smbus2 smmap sniffio snowballstemmer snowflake-connector-python
snowflake-sqlalchemy sortedcontainers soundfile soupsieve spacy sphinx sphinx-autobuild sphinx-copybutton
sphinx-design sphinx-rtd-theme sphinxcontrib-applehelp sphinxcontrib-devhelp sphinxcontrib-htmlhelp
sphinxcontrib-jsmath sphinxcontrib-qthelp sphinxcontrib-serializinghtml sqlalchemy sqlglot sqlmodel sqlparse
sse-starlette sshtunnel stack-data starlette statsd statsmodels strawberry-graphql streamlit strictyaml stripe
structlog sympy ta-lib tables tabulate telethon tenacity tensorboard tensorflow tensorflow-cpu
tensorflow-datasets tensorflow-estimator termcolor terminado testcontainers testfixtures text-unidecode
textblob textual threadpoolctl thrift tiktoken time-machine timm tinycss2 tldextract together tokenizers toml
tomli tomlkit toolz torch torchaudio torchmetrics torchvision tornado tortoise-orm tox tqdm trafilatura
traitlets transformers treq trimesh trio triton trl troposphere trove-classifiers tsfresh tweepy twilio twine
twisted typeguard typer types-protobuf types-python-dateutil types-pytz types-pyyaml types-redis types-requests
types-setuptools types-six types-toml typing-extensions typing-inspection tzdata tzlocal ujson ultralytics
uncertainties unearth unidecode unittest-xml-reporting unstructured untangle uritemplate urllib3 uv uvicorn
uvloop vaex vcrpy vine virtualenv vllm voluptuous vtk vulture w3lib wagtail waitress wandb watchdog watchfiles
wcwidth weasyprint weaviate-client webencodings websocket-client websockets werkzeug wheel whitenoise
widgetsnbextension wrapt wsproto wxpython xarray xdg-base-dirs xformers xgboost xlrd xlsxwriter xmltodict yapf
yarl yaspin yfinance yt-dlp zappa zarr zipline-reloaded zipp zmq zope.interface
`;

const OWN_SPELLINGS = `
typing_extensions typing_inspection annotated_types importlib_metadata charset_normalizer pydantic_core pydantic_settings
python_multipart python_dotenv huggingface_hub sentence_transformers pytest_asyncio pytest_cov pytest_mock pytest_xdist
pyasn1_modules et_xmlfile jaraco.classes zope.interface ruamel.yaml ruamel.yaml.clib flask_cors google_auth google_api_core
`;

const words = (text) => text.trim().split(/\s+/);

export const POPULAR = Object.freeze({
  npm: new Set(words(NPM)),
  pypi: new Set(words(PYPI).flatMap((name) => [name, name.replace(/[-_.]+/g, '-')]).concat(words(OWN_SPELLINGS))),
});
