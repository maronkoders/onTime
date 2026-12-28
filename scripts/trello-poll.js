require('dotenv').config();

const BOARD_SHORT_LINK = process.env.TRELLO_BOARD_ID || '7E7J0DKq';
const API_KEY = process.env.TRELLO_API_KEY;
const API_TOKEN = process.env.TRELLO_TOKEN;
const WATCH_MODE = process.argv.includes('--watch');
const WATCH_SECONDS = Number(process.env.TRELLO_POLL_SECONDS || 30);

if (!API_KEY || !API_TOKEN) {
  console.error('Missing TRELLO_API_KEY or TRELLO_TOKEN in .env');
  console.error('');
  console.error('Quick setup (1 minute):');
  console.error('  1. Open https://trello.com/power-ups/admin -> New -> create an integration to get your API Key');
  console.error('  2. Click "generate a Token" on that same page to get your Token');
  console.error('  3. Add both to your local .env:');
  console.error('       TRELLO_API_KEY=your_key');
  console.error('       TRELLO_TOKEN=your_token');
  console.error('  4. Re-run: npm run trello:poll (or npm run trello:poll -- --watch)');
  process.exit(1);
}

async function pollOnce() {
  const url =
    `https://api.trello.com/1/boards/${encodeURIComponent(BOARD_SHORT_LINK)}/lists` +
    `?cards=open&card_fields=name,shortUrl,dateLastActivity&fields=name` +
    `&key=${encodeURIComponent(API_KEY)}&token=${encodeURIComponent(API_TOKEN)}`;

  const res = await fetch(url);
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Trello API ${res.status}: ${body.slice(0, 200)}`);
  }

  const lists = await res.json();
  const stamp = new Date().toLocaleTimeString('en-GB', { timeZone: 'Africa/Harare', hour12: false });

  console.log(`\n=== OnTime Trello Poll (${stamp} CAT) ===`);
  let actionCount = 0;

  for (const list of lists) {
    const cards = Array.isArray(list.cards) ? list.cards : [];
    const isActionList =
      list.name.toLowerCase() === 'ready to build' ||
      list.name.toLowerCase() === 'ready to deploy';
    if (isActionList) actionCount += cards.length;

    console.log(`\n[${list.name}] (${cards.length})`);
    if (cards.length === 0) {
      console.log('  (empty)');
      continue;
    }
    for (const card of cards) {
      console.log(`  - ${card.name}`);
      console.log(`    ${card.shortUrl}`);
    }
  }

  console.log(
    actionCount > 0
      ? `\n-> ${actionCount} card(s) waiting in Ready to Build / Ready to Deploy.`
      : '\n-> No cards waiting in Ready to Build or Ready to Deploy.'
  );
}

async function main() {
  await pollOnce();
  if (WATCH_MODE) {
    console.log(`\nWatching every ${WATCH_SECONDS}s (Ctrl+C to stop)...`);
    setInterval(() => {
      pollOnce().catch((err) => console.error(`Poll error: ${err.message}`));
    }, WATCH_SECONDS * 1000);
  }
}

main().catch((err) => {
  console.error(`Failed to poll Trello: ${err.message}`);
  process.exit(1);
});
