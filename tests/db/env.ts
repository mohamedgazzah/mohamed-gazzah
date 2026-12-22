import { TEST_KEYS, testUrls } from './test-env'

// Runs in each test worker before any test module loads the app's database clients.
process.env.MIGRATION_DATABASE_URL = testUrls.migration
process.env.DATABASE_URL = testUrls.app
process.env.PUBLIC_DATABASE_URL = testUrls.public
process.env.APP_ENV = 'test'
process.env.STORAGE_DRIVER = 'local'
process.env.STORAGE_LOCAL_DIR = '.data/test-uploads'
// Publishing from news reports is off unless a test turns it on (tests/db/news-autopublish.test.ts), whatever .env says.
delete process.env.NEWS_AUTOPUBLISH
delete process.env.NEWS_AUTOPUBLISH_MAX_PER_DAY
// So is Bing News (NEWS_SCAN_BING=on): only the tests about it turn it on.
delete process.env.NEWS_SCAN_BING
// No Bluesky accounts, and the backfill's default limits, unless a test sets them (tests/db/news-coverage.test.ts).
delete process.env.NEWS_SCAN_BLUESKY_ACCOUNTS
delete process.env.NEWS_BACKFILL_MAX_ARTICLES
delete process.env.NEWS_BACKFILL_MAX_PUBLISH
Object.assign(process.env, TEST_KEYS)
