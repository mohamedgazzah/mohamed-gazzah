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
Object.assign(process.env, TEST_KEYS)
