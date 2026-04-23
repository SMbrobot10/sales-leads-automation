import { chromium, firefox, webkit } from 'playwright';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { access, mkdir, rm, writeFile } from 'node:fs/promises';
import readline from 'node:readline/promises';
import path from 'node:path';

const execFileAsync = promisify(execFile);

const BOARD_URL =
  process.env.BOARD_URL ?? 'https://trello.com/b/0Efm3piZ/crm-sample';
const FORM_URL =
  process.env.FORM_URL ??
  'https://docs.google.com/forms/d/e/1FAIpQLSdkcycf1BaLtlGTLyrcwOooG5l8zUpmTs6Es8HrwTApyI0pWw/formResponse?pli=1';
const BROWSER = process.env.BROWSER ?? 'chrome';
const ATTACH_TO_CDP = process.env.ATTACH_TO_CDP !== 'false';
const CDP_URL = process.env.CDP_URL ?? 'http://127.0.0.1:9222';
const AUTH_DIR = path.join(process.cwd(), '.auth');
const SCREEN_RECORD_DIR = path.join(process.cwd(), 'screen_records');
const STORAGE_STATE_PATH =
  process.env.STORAGE_STATE_PATH ?? path.join(AUTH_DIR, `${BROWSER}-state.json`);
const LEADS_LIST_NAME = process.env.LEADS_LIST_NAME ?? 'New Leads';
const QUALIFIED_LIST_NAME = process.env.QUALIFIED_LIST_NAME ?? 'Qualified';
const NOT_QUALIFIED_LIST_NAME =
  process.env.NOT_QUALIFIED_LIST_NAME ?? 'Not Qualified';
const parsedIncomeThreshold = Number(process.env.INCOME_THRESHOLD ?? '100000');
const INCOME_THRESHOLD = Number.isFinite(parsedIncomeThreshold)
  ? parsedIncomeThreshold
  : 100000;
const parsedLeadLimit = Number(process.env.LEAD_LIMIT ?? '10');
const LEAD_LIMIT =
  Number.isFinite(parsedLeadLimit) && parsedLeadLimit > 0
    ? parsedLeadLimit
    : 10;
const KEEP_OPEN = process.env.KEEP_OPEN === 'true';
const USE_CODEX_SUMMARY = process.env.USE_CODEX_SUMMARY !== 'false';
const RECORD_SCREENS = process.env.RECORD_SCREENS !== 'false';
const SLOW_MO = Number(process.env.SLOW_MO ?? '150');
const CODEX_SUMMARY_HELPER = path.join(process.cwd(), 'codex_summary_pty.py');

async function main() {
  console.log(`Browser: ${BROWSER}`);
  console.log(`Attach to CDP: ${ATTACH_TO_CDP}`);
  if (!ATTACH_TO_CDP) {
    console.log(`Storage state: ${STORAGE_STATE_PATH}`);
  }
  let context;
  let browser;
  let stopTrelloRecording;
  let stopFormRecording;

  try {
    ({ browser, context } = await setupBrowserSession());
    const { trelloPage, formPage } = await getOrCreateWorkPages(context);
    await ensureWorkflowAccess(context, trelloPage, formPage);

    if (RECORD_SCREENS && BROWSER === 'chrome') {
      ({ stopTrelloRecording, stopFormRecording } = await startWorkflowRecordings(
        context,
        trelloPage,
        formPage
      ));
      console.log(`Recording screens to ${SCREEN_RECORD_DIR}`);
    }

    console.log('Opening Trello board...');
    await trelloPage.goto(BOARD_URL, { waitUntil: 'domcontentloaded' });
    console.log('Opening Google Form...');
    await formPage.goto(FORM_URL, { waitUntil: 'domcontentloaded' });

    const cardRefs = await collectCardRefs(trelloPage, LEADS_LIST_NAME, LEAD_LIMIT);
    console.log(`Found ${cardRefs.length} cards in "${LEADS_LIST_NAME}".`);

    for (const [index, cardRef] of cardRefs.entries()) {
      await processLead(index, cardRefs.length, trelloPage, formPage, cardRef);
    }
  } finally {
    await finalizeRecordings(stopTrelloRecording, stopFormRecording);
    await finalizeBrowserSession(browser, context);
  }
}

async function getOrCreateWorkPages(context) {
  const pages = context.pages();
  const trelloPage =
    pages.find((page) => page.url().startsWith('https://trello.com/')) ??
    (await context.newPage());
  const formPage =
    pages.find((page) => page.url().startsWith('https://docs.google.com/forms/')) ??
    (await context.newPage());

  return { trelloPage, formPage };
}

async function setupBrowserSession() {
  if (ATTACH_TO_CDP) {
    if (BROWSER !== 'chrome') {
      throw new Error('CDP attach mode only supports Chromium/Chrome.');
    }

    console.log(`Connecting to existing Chrome session at ${CDP_URL}...`);
    const browser = await chromium.connectOverCDP(CDP_URL);
    const context = browser.contexts()[0];
    if (!context) {
      throw new Error(`No Chromium context available at ${CDP_URL}.`);
    }

    console.log('Attached to Chrome session.');
    return { browser, context };
  }

  await mkdir(AUTH_DIR, { recursive: true });
  console.log('Launching browser...');
  const browser = await launchBrowser();
  const context = await browser.newContext({
    storageState: (await fileExists(STORAGE_STATE_PATH))
      ? STORAGE_STATE_PATH
      : undefined,
    viewport: null
  });
  console.log('Browser launched.');

  return { browser, context };
}

async function ensureWorkflowAccess(context, trelloPage, formPage) {
  if (ATTACH_TO_CDP) {
    await ensureAuthenticatedAttached(trelloPage, formPage);
    return;
  }

  await ensureAuthenticated(context, trelloPage, formPage);
}

async function startWorkflowRecordings(context, trelloPage, formPage) {
  await mkdir(SCREEN_RECORD_DIR, { recursive: true });
  const timestamp = createTimestamp();

  // Record each page separately so debugging a failed run is easier.
  const stopTrelloRecording = await startPageRecording(
    context,
    trelloPage,
    `trello-${timestamp}.mp4`
  );
  const stopFormRecording = await startPageRecording(
    context,
    formPage,
    `google-form-${timestamp}.mp4`
  );

  return { stopTrelloRecording, stopFormRecording };
}

async function finalizeRecordings(stopTrelloRecording, stopFormRecording) {
  if (stopTrelloRecording) {
    await stopTrelloRecording().catch((error) => {
      console.warn(`Failed to finalize Trello recording: ${error.message}`);
    });
  }

  if (stopFormRecording) {
    await stopFormRecording().catch((error) => {
      console.warn(`Failed to finalize Google Form recording: ${error.message}`);
    });
  }
}

async function finalizeBrowserSession(browser, context) {
  if (context && !ATTACH_TO_CDP) {
    await context.storageState({ path: STORAGE_STATE_PATH }).catch(() => {});
  }

  if (context && !KEEP_OPEN && !ATTACH_TO_CDP) {
    await context.close();
  }

  if (browser && !KEEP_OPEN && !ATTACH_TO_CDP) {
    await browser.close().catch(() => {});
  }
}

async function processLead(index, totalCount, trelloPage, formPage, cardRef) {
  console.log(`Extracting lead from ${cardRef.name}...`);
  const lead = await extractLead(trelloPage, cardRef);
  const outcome = decideLeadOutcome(lead);

  if (outcome.isQualified) {
    console.log(`Generating summary for ${cardRef.name}...`);
    lead.summary = USE_CODEX_SUMMARY
      ? await generateLeadSummary(lead)
      : buildSummary(lead.name, lead.notes, lead.metadata);
  }

  console.log(`\n[${index + 1}/${totalCount}] ${lead.name}`);
  console.log(
    `Decision: ${outcome.isQualified ? 'qualified' : 'not qualified'} -> ${outcome.destinationList}`
  );
  console.log(JSON.stringify(lead, null, 2));

  if (outcome.isQualified) {
    await submitLead(formPage, lead);
  }

  await moveCardToList(trelloPage, cardRef, outcome.destinationList);
}

function decideLeadOutcome(lead) {
  const income = Number(lead.metadata?.income);
  const isQualified = Number.isFinite(income) && income > INCOME_THRESHOLD;

  return {
    income,
    isQualified,
    destinationList: isQualified ? QUALIFIED_LIST_NAME : NOT_QUALIFIED_LIST_NAME
  };
}

async function collectCardRefs(page, listName, limit) {
  const list = getListLocator(page, listName);
  const addCardButton = getAddCardButton(list, listName);
  try {
    await addCardButton.waitFor({ state: 'visible', timeout: 45000 });
  } catch (error) {
    const title = await page.title().catch(() => '');
    const bodyText = normalizeWhitespace(
      await page.locator('body').textContent().catch(() => '')
    ).slice(0, 1500);

    throw new Error(
      [
        `Could not find list "${listName}" on Trello.`,
        `URL: ${page.url()}`,
        `Title: ${title}`,
        `Body snippet: ${bodyText}`
      ].join('\n\n'),
      { cause: error }
    );
  }

  const cardLinks = list.locator('a[href*="/c/"]');
  const cardCount = await cardLinks.count();
  const refs = [];

  for (let index = 0; index < Math.min(cardCount, limit); index += 1) {
    const cardLink = cardLinks.nth(index);
    const name = (await cardLink.textContent())?.trim();
    const url = await cardLink.getAttribute('href');

    if (!name || !url) {
      continue;
    }

    refs.push({
      name,
      url: new URL(url, BOARD_URL).toString()
    });
  }

  return refs;
}

async function extractLead(page, cardRef) {
  await page.goto(cardRef.url, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const leadText = await extractLeadText(page);
    const lead = buildLeadFromText(cardRef.name, leadText);

    if (hasLeadData(lead)) {
      return lead;
    }

    if (attempt < 3) {
      await page.waitForTimeout(1000);
    }
  }

  throw new Error(`Failed to parse lead details for ${cardRef.name} from ${cardRef.url}`);
}

async function submitLead(page, lead) {
  await page.goto(FORM_URL, { waitUntil: 'domcontentloaded' });

  const { firstName, lastName } = splitName(lead.name);

  await fillQuestionTextbox(page, 'First Name', firstName);
  await fillQuestionTextbox(page, 'Last Name', lastName);
  await page.getByRole('button', { name: 'Next' }).click();

  await fillQuestionTextbox(page, 'Email', lead.email);
  await fillQuestionTextbox(page, 'Phone', lead.phone);
  await fillQuestionTextbox(page, 'Street', lead.street);
  await fillQuestionTextbox(page, 'City', lead.city);
  await fillQuestionTextbox(page, 'State', lead.state);
  await fillQuestionTextbox(page, 'ZIP', lead.zip);
  await page.getByRole('button', { name: 'Next' }).click();

  await fillQuestionTextbox(page, 'User Summary', lead.summary);
  await page.getByRole('button', { name: 'Submit' }).click();
}

async function moveCardToList(page, cardRef, destinationListName) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await page.goto(BOARD_URL, { waitUntil: 'domcontentloaded' });

    const sourceList = getListLocator(page, LEADS_LIST_NAME);
    const destinationList = getListLocator(page, destinationListName);
    const sourceAddCardButton = getAddCardButton(sourceList, LEADS_LIST_NAME);
    const destinationAddCardButton = getAddCardButton(destinationList, destinationListName);

    await sourceAddCardButton.waitFor({ state: 'visible', timeout: 45000 });
    await destinationAddCardButton.waitFor({ state: 'visible', timeout: 45000 });

    const card = getCardLocator(sourceList, cardRef.name);
    const existingDestinationCard = getCardLocator(destinationList, cardRef.name);

    if (await existingDestinationCard.count()) {
      console.log(`${cardRef.name} is already in "${destinationListName}".`);
      return;
    }

    await card.waitFor({ state: 'visible', timeout: 15000 });
    await sourceList.scrollIntoViewIfNeeded();
    await destinationList.scrollIntoViewIfNeeded();

    const destinationCards = destinationList.locator('ol[data-testid="list-cards"]').first();
    await card.dragTo(destinationCards);

    const movedCard = getCardLocator(destinationList, cardRef.name);

    try {
      await movedCard.waitFor({ state: 'visible', timeout: 4000 });
      console.log(`Moved ${cardRef.name} to "${destinationListName}".`);
      return;
    } catch (error) {
      if (attempt === 3) {
        throw error;
      }
    }
  }
}

async function fillQuestionTextbox(page, label, value) {
  const question = page.locator('div[role="listitem"]').filter({
    has: page.getByText(new RegExp(`^${escapeRegExp(label)}\\s*$`))
  }).first();
  const field = question.locator('input[type="text"], textarea').first();
  await field.waitFor({ state: 'visible' });
  await field.fill(value ?? '');
}

async function startPageRecording(context, page, outputFileName) {
  const session = await context.newCDPSession(page);
  const tempDir = path.join(
    SCREEN_RECORD_DIR,
    `${outputFileName.replace(/\.mp4$/i, '')}-frames`
  );
  const outputPath = path.join(SCREEN_RECORD_DIR, outputFileName);
  let frameCount = 0;

  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });

  session.on('Page.screencastFrame', async ({ data, sessionId }) => {
    frameCount += 1;
    const framePath = path.join(
      tempDir,
      `frame-${String(frameCount).padStart(6, '0')}.jpg`
    );

    await writeFile(framePath, Buffer.from(data, 'base64'));
    await session.send('Page.screencastFrameAck', { sessionId });
  });

  await session.send('Page.enable');
  await session.send('Page.startScreencast', {
    format: 'jpeg',
    quality: 80,
    everyNthFrame: 1
  });

  return async () => {
    await session.send('Page.stopScreencast').catch(() => {});

    if (frameCount === 0) {
      await rm(tempDir, { recursive: true, force: true });
      throw new Error(`No frames captured for ${outputFileName}`);
    }

    try {
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-framerate',
          '10',
          '-i',
          path.join(tempDir, 'frame-%06d.jpg'),
          '-vf',
          'scale=trunc(iw/2)*2:trunc(ih/2)*2',
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          outputPath
        ],
        {
          cwd: process.cwd(),
          maxBuffer: 1024 * 1024 * 8
        }
      );
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }

    console.log(`Saved screen recording: ${outputPath}`);
  };
}

function extractMetadata(text) {
  const jsonMatch = text.match(/\{[\s\S]*\}/);

  if (!jsonMatch) {
    return {};
  }

  try {
    return JSON.parse(jsonMatch[0]);
  } catch {
    return {};
  }
}

async function extractLeadText(page) {
  const dialogTexts = await page.getByRole('dialog').evaluateAll((nodes) =>
    nodes.map((node) => node.innerText || '')
  );
  const bodyText = await page.locator('body').innerText();
  const candidates = [...dialogTexts, bodyText].map(normalizeWhitespace).filter(Boolean);

  return (
    candidates.find((text) => /Email:|Phone:|Address:/i.test(text) && /Notes:/i.test(text)) ??
    candidates.sort((a, b) => b.length - a.length)[0] ??
    ''
  );
}

function buildLeadFromText(name, text) {
  const email = matchValue(text, /Email:\s*([^\s]+@[^\s]+)/i);
  const phone = matchValue(text, /Phone:\s*([^\n]+?)(?=\nAddress:|$)/i);
  const address = matchValue(text, /Address:\s*([^\n]+?)(?=\nNotes:|$)/i);
  const notes = matchValue(
    text,
    /Notes:\s*([\s\S]+?)(?=\n\s*\{|"job":|Comments and activity|$)/i
  );
  const metadata = extractMetadata(text);
  const addressParts = splitAddress(address);

  return {
    name,
    email,
    phone,
    address,
    street: addressParts.street,
    city: addressParts.city,
    state: addressParts.state,
    zip: addressParts.zip,
    notes,
    metadata,
    summary: ''
  };
}

function hasLeadData(lead) {
  return Boolean(
    lead.email ||
      lead.phone ||
      lead.address ||
      lead.notes ||
      Object.keys(lead.metadata).length
  );
}

function splitAddress(address) {
  const parts = (address ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  const [street = '', city = '', stateZip = ''] = parts;
  const stateZipMatch = stateZip.match(/^([A-Z]{2})\s+(\d{5}(?:-\d{4})?)$/i);

  return {
    street,
    city,
    state: stateZipMatch?.[1] ?? '',
    zip: stateZipMatch?.[2] ?? ''
  };
}

function getListLocator(page, listName) {
  return page.locator('div[data-testid="list"]').filter({
    has: page.locator(`h2[data-testid="list-name"]:has-text("${listName}")`)
  }).first();
}

function getAddCardButton(list, listName) {
  return list.getByRole('button', {
    name: `Add a card in ${listName}`
  }).first();
}

function getCardLocator(list, cardName) {
  return list
    .locator('li[data-testid="list-card"]')
    .filter({ hasText: cardName })
    .first();
}

function buildSummary(name, notes, metadata) {
  const lines = [`Lead: ${name}`];

  if (notes) {
    lines.push(`Notes: ${notes}`);
  }

  for (const [key, value] of Object.entries(metadata)) {
    lines.push(`${humanizeKey(key)}: ${formatValue(value)}`);
  }

  return lines.join('\n');
}

async function generateLeadSummary(lead) {
  const payload = JSON.stringify(
    {
      name: lead.name,
      email: lead.email,
      phone: lead.phone,
      address: lead.address,
      notes: lead.notes,
      metadata: lead.metadata
    },
    null,
    2
  );
  const prompt = [
    'Write a short, polished buyer intake summary in plain English.',
    'Sound like a thoughtful human account manager.',
    'Do not mention JSON, metadata, or that this was generated.',
    'Do not copy the notes verbatim unless a phrase is naturally necessary.',
    'Keep it to 4-6 sentences.',
    'Include relevant life details, buying context, and urgency when present.',
    'Return only the summary text.',
    '',
    payload
  ].join('\n');

  try {
    const { stdout } = await execFileAsync(
      'python3',
      [CODEX_SUMMARY_HELPER, prompt],
      {
        cwd: process.cwd(),
        timeout: 30000,
        maxBuffer: 1024 * 1024
      }
    );

    const summary = stdout.trim();
    if (summary) {
      return summary;
    }
  } catch (error) {
    console.warn(`Codex summary generation failed for ${lead.name}: ${error.message}`);
  }

  return buildSummary(lead.name, lead.notes, lead.metadata);
}

async function launchBrowser() {
  if (BROWSER === 'firefox') {
    return firefox.launch({
      headless: false,
      slowMo: SLOW_MO,
      args: []
    });
  }

  if (BROWSER === 'webkit') {
    return webkit.launch({
      headless: false,
      slowMo: SLOW_MO
    });
  }

  return chromium.launch({
    channel: BROWSER === 'chrome' ? 'chrome' : undefined,
    headless: false,
    slowMo: SLOW_MO
  });
}

async function ensureAuthenticated(context, trelloPage, formPage) {
  const trelloReady = await canAccessTrello(trelloPage);
  const formReady = await canAccessForm(formPage);

  if (trelloReady && formReady) {
    return;
  }

  console.log('Stored session is missing or expired.');
  console.log('The browser is open. Log in to Trello and Google Forms manually.');
  console.log(`Trello URL: ${BOARD_URL}`);
  console.log(`Form URL: ${FORM_URL}`);
  console.log('When both pages are accessible, return here and press Enter.');

  await trelloPage.goto(BOARD_URL, { waitUntil: 'domcontentloaded' });
  await formPage.goto(FORM_URL, { waitUntil: 'domcontentloaded' });
  await formPage.bringToFront();
  await formPage.waitForTimeout(500);
  await trelloPage.bringToFront();
  console.log('Brought the Trello tab to the front. Use browser tabs to switch between Trello and the Google Form if needed.');
  await waitForEnter();

  if (!(await canAccessTrello(trelloPage))) {
    throw new Error('Trello is still not accessible after manual login.');
  }

  if (!(await canAccessForm(formPage))) {
    throw new Error('Google Form is still not accessible after manual login.');
  }

  await context.storageState({ path: STORAGE_STATE_PATH });
  console.log(`Saved authenticated session to ${STORAGE_STATE_PATH}`);
}

async function ensureAuthenticatedAttached(trelloPage, formPage) {
  const trelloReady = await canAccessTrello(trelloPage);
  const formReady = await canAccessForm(formPage);

  if (trelloReady && formReady) {
    return;
  }

  console.log('The attached Chrome session needs manual login or access confirmation.');
  console.log(`Trello URL: ${BOARD_URL}`);
  console.log(`Form URL: ${FORM_URL}`);
  console.log('Complete login in the attached Chrome window, then return here and press Enter.');

  await trelloPage.goto(BOARD_URL, { waitUntil: 'domcontentloaded' });
  await formPage.goto(FORM_URL, { waitUntil: 'domcontentloaded' });
  await formPage.bringToFront();
  await formPage.waitForTimeout(500);
  await trelloPage.bringToFront();
  console.log('Brought the Trello tab to the front. Switch tabs in Chrome as needed.');
  await waitForEnter();

  if (!(await canAccessTrello(trelloPage))) {
    throw new Error('Trello is still not accessible after manual login in attached Chrome.');
  }

  if (!(await canAccessForm(formPage))) {
    throw new Error(
      'Google Form is still not accessible after manual login in attached Chrome.'
    );
  }
}

async function canAccessTrello(page) {
  await page.goto(BOARD_URL, { waitUntil: 'domcontentloaded' });

  const addCardButton = page.getByRole('button', {
    name: `Add a card in ${LEADS_LIST_NAME}`
  });

  if (await addCardButton.count()) {
    return addCardButton.first().isVisible().catch(() => false);
  }

  const bodyText = normalizeWhitespace(
    await page.locator('body').textContent().catch(() => '')
  );
  return !/Sign up to see this board|Log in|Request access/i.test(bodyText);
}

async function canAccessForm(page) {
  await page.goto(FORM_URL, { waitUntil: 'domcontentloaded' });

  const emailField = page.getByRole('textbox', { name: 'Email', exact: true });
  if (await emailField.count()) {
    return emailField.first().isVisible().catch(() => false);
  }

  const bodyText = normalizeWhitespace(
    await page.locator('body').textContent().catch(() => '')
  );
  return /Buyer Intake/i.test(bodyText) && !/Sign in/i.test(bodyText);
}

async function waitForEnter() {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
  });

  try {
    await rl.question('');
  } finally {
    rl.close();
  }
}

async function fileExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function humanizeKey(key) {
  return key
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function formatValue(value) {
  if (Array.isArray(value)) {
    return value.join(', ');
  }

  return String(value);
}

function matchValue(text, pattern) {
  return text.match(pattern)?.[1]?.trim() ?? '';
}

function splitName(name) {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    return { firstName: '', lastName: '' };
  }
  if (parts.length === 1) {
    return { firstName: parts[0], lastName: '' };
  }

  return {
    firstName: parts[0],
    lastName: parts.slice(1).join(' ')
  };
}

function normalizeWhitespace(text) {
  return (text ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n+/g, '\n')
    .trim();
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function createTimestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
