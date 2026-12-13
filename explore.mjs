import { chromium } from 'playwright';

const browser = await chromium.launch({ headless: false });
const page = await browser.newPage();
await page.goto('http://localhost:5174');
await page.waitForTimeout(3000);

// Print all visible text
const texts = await page.locator('*').allTextContents();
console.log('=== ALL TEXT ===');
for (const t of texts) {
  if (t.trim()) console.log(t.trim());
}

// Print all buttons
const buttons = await page.locator('button').all();
console.log('\n=== BUTTONS ===');
for (const b of buttons) {
  const text = await b.textContent();
  console.log(text?.trim());
}

// Print all links
const links = await page.locator('a').all();
console.log('\n=== LINKS ===');
for (const l of links) {
  const text = await l.textContent();
  const href = await l.getAttribute('href');
  console.log(text?.trim(), '->', href);
}

await page.screenshot({ path: '/tmp/app.png', fullPage: true });
console.log('\nScreenshot saved to /tmp/app.png');

await browser.close();