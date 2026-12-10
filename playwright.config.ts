import { defineConfig, devices } from '@playwright/test';

/**
 * See https://playwright.dev/docs/test-configuration.
 *
 * tests/ 下的 E2E 用例都是 Electron 桌面端与播放器网页端测试，统一跑在 Chromium 上：
 * CI 只安装 `chromium --only-shell`，也没有为 Firefox/WebKit 准备 Electron 运行环境。
 * 因此这里只声明 chromium 一个 project——否则本地 `npx playwright test` 会把同一批
 * Electron 用例在 Firefox/WebKit 上再跑一遍，既慢又没有意义。
 */
export default defineConfig({
  testDir: './tests',
  /* 只收集 Playwright 的 *.spec.ts；tests/*.test.cjs 是 `node --test` 用例，不能被 Playwright 当测试文件加载。 */
  testMatch: '**/*.spec.ts',
  /* 官方脚手架示例已删除；留一条忽略规则，避免以后误把示例 spec 放回来。 */
  testIgnore: '**/example.spec.ts',
  /* Run tests in files in parallel */
  fullyParallel: true,
  /* Fail the build on CI if you accidentally left test.only in the source code. */
  forbidOnly: !!process.env.CI,
  /* Retry on CI only */
  retries: process.env.CI ? 2 : 0,
  /* Opt out of parallel tests on CI. */
  workers: process.env.CI ? 1 : undefined,
  /* Reporter to use. See https://playwright.dev/docs/test-reporters */
  reporter: 'html',
  /* Shared settings for all the projects below. See https://playwright.dev/docs/api/class-testoptions. */
  use: {
    /* Collect trace when retrying the failed test. See https://playwright.dev/docs/trace-viewer */
    trace: 'on-first-retry',
  },

  /*
   * 测试自己启动 Electron / 本地静态服务器，不需要 webServer；移动端与其它品牌浏览器
   * 未纳入 CI，也不声明 project。
   */
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
