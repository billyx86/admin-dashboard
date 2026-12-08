import { test, expect } from '@playwright/test';

test.use({ animations: 'disabled' });

test('dashboard renders at the committed baseline', async ({ page }) => {
  await page.goto('/');
  await page.waitForLoadState('load');
  await page.waitForTimeout(1200);
  await expect(page).toHaveScreenshot('dashboard-light.png', {
    maxDiffPixelRatio: 0.02,
  });
});
