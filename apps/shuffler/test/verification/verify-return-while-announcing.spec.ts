import { test, expect, APIRequestContext } from '@playwright/test';
import { ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { DEFAULT_PRECON_DECK } from './seedGame.js';

/** A Spine that seats everyone and can make the Shuffler wait for its answer to an announcement. */
class SlowSpine {
  private server!: Server;
  private readonly streams = new Map<string, ServerResponse[]>();
  private seq = 0;
  private holding = false;
  private unanswered: ServerResponse[] = [];
  url = '';

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      const [, , tableId, , stream] = req.url!.split('/');
      if (stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(': heartbeat\n\n');
        this.streams.set(tableId, [...(this.streams.get(tableId) ?? []), res]);
        return;
      }
      req.resume().on('end', () => {
        if (tableId && this.holding) this.unanswered.push(res);
        else if (tableId) res.writeHead(201).end('{}');
        else {
          const id = `table-${randomUUID()}`;
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ tableId: id, seatId: `seat-of-${id}`, seatNumber: 1, tableUrl: `http://table.example/t/${id}` }));
        }
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop(): void {
    this.server.closeAllConnections();
    this.server.close();
  }

  isFollowing(tableId: string): boolean {
    return this.streams.has(tableId);
  }

  holdAnswers(): void {
    this.holding = true;
  }

  get waitingForAnswer(): number {
    return this.unanswered.length;
  }

  answer(): void {
    this.holding = false;
    for (const res of this.unanswered.splice(0)) res.writeHead(201).end('{}');
  }

  cardReturned(tableId: string, card: { gameCardIndex: number; cardDefinitionId: string }): void {
    const event = {
      id: randomUUID(),
      tableId,
      name: 'card.returned',
      occurredAt: new Date().toISOString(),
      initiator: { seatId: `seat-of-${tableId}`, playerName: 'Jess' },
      occurredIn: 'tabletop',
      origin: 'tabletop.cardShapeHook',
      significance: 'domain',
      schemaVersion: 2,
      seq: ++this.seq,
      payload: { card: { cardDefinitionId: card.cardDefinitionId }, gameCardIndex: card.gameCardIndex, seat: `seat-of-${tableId}`, fromZone: 'battlefield' },
    };
    for (const stream of this.streams.get(tableId) ?? []) stream.write(`data: ${JSON.stringify({ event })}\n\n`);
  }
}

interface SavedCard {
  gameCardIndex: number;
  cardDefinitionId: string;
  location: { type: string; position?: number };
}

const spine = new SlowSpine();
const port = 20000 + Math.floor(Math.random() * 20000);
const shufflerUrl = `http://localhost:${port}`;
let shuffler: ChildProcess;

test.beforeAll(async ({ request }) => {
  await spine.start();
  shuffler = spawn('node', ['dist/server.js'], {
    env: { ...process.env, PORT: String(port), SPINE_URL: spine.url, PORT_PERSIST_STATE: 'in-memory', PORT_PERSIST_PREP: 'in-memory', PORT_CARD_REPOSITORY: 'in-memory' },
    stdio: 'ignore',
  });
  await expect(async () => expect((await request.get(`${shufflerUrl}/health`)).ok()).toBe(true)).toPass({ timeout: 10000 });
});

test.afterAll(() => {
  shuffler?.kill();
  spine.stop();
});

async function cardsOf(request: APIRequestContext, gameId: string): Promise<{ tableId: string; cards: SavedCard[] }> {
  const html = await (await request.get(`${shufflerUrl}/debug-state/${gameId}`)).text();
  const saved = JSON.parse(html.match(/<pre class="hidden">([\s\S]*?)<\/pre>/)![1]);
  return { tableId: saved.spineTableId, cards: saved.gameCards };
}

interface Move {
  name: string;
  path: (card: number) => string;
  from: (cards: SavedCard[]) => SavedCard | undefined;
  to: string;
}

const inHand = (cards: SavedCard[]) => cards.find((c) => c.location.type === 'Hand');
const onTable = (cards: SavedCard[]) => cards.find((c) => c.location.type === 'Table');
const libraryInOrder = (cards: SavedCard[]) => cards.filter((c) => c.location.type === 'Library').sort((a, b) => a.location.position! - b.location.position!);

const MOVES: Move[] = [
  { name: 'playing a card', path: (card) => `/play-card/GAME/${card}`, from: inHand, to: 'Table' },
  { name: 'discarding', path: (card) => `/discard-card/GAME/${card}`, from: inHand, to: 'Table' },
  { name: 'playing the top card face down', path: () => '/play-top-card-face-down/GAME', from: (cards) => libraryInOrder(cards)[0], to: 'Table' },
  { name: 'playing the bottom card face down', path: () => '/play-bottom-card-face-down/GAME', from: (cards) => libraryInOrder(cards).at(-1), to: 'Table' },
  { name: 'milling', path: () => '/mill/GAME', from: (cards) => libraryInOrder(cards)[0], to: 'Table' },
  { name: 'taking a card back to look at', path: (card) => `/look-at-card/GAME/${card}`, from: onTable, to: 'LookAt' },
  { name: 'taking a card back to hand', path: (card) => `/put-in-hand/GAME/${card}`, from: onTable, to: 'Hand' },
  { name: 'taking a card back to the top', path: (card) => `/put-on-top/GAME/${card}`, from: onTable, to: 'Library' },
  { name: 'taking a card back to the bottom', path: (card) => `/put-on-bottom/GAME/${card}`, from: onTable, to: 'Library' },
];

async function startGameAtTable(request: APIRequestContext, tableName: string): Promise<string> {
  const prepared = await request.post(`${shufflerUrl}/deck`, { form: { 'deck-source': 'precon', 'precon-deck': DEFAULT_PRECON_DECK } });
  const prepId = prepared.url().match(/\/prepare\/([^/?]+)/)![1];
  const started = await request.post(`${shufflerUrl}/start-game`, { form: { 'prep-id': prepId, 'table-name': tableName, 'player-name': 'Jess' } });
  return started.url().match(/\/game\/([^/?]+)/)![1];
}

for (const move of MOVES) {
  test(`a card returned from the table while the Spine is slow to hear about ${move.name} stays returned`, async ({ request }) => {
    const gameId = await startGameAtTable(request, move.name);
    const { tableId, cards } = await cardsOf(request, gameId);
    await expect.poll(() => spine.isFollowing(tableId)).toBe(true);
    const [played, returned] = cards.filter((c) => c.location.type === 'Hand');
    for (const card of [played, returned]) expect((await request.post(`${shufflerUrl}/play-card/${gameId}/${card.gameCardIndex}`)).ok()).toBe(true);

    const where = async (card: SavedCard) => (await cardsOf(request, gameId)).cards[card.gameCardIndex].location.type;
    const moving = move.from((await cardsOf(request, gameId)).cards.filter((c) => c.gameCardIndex !== returned.gameCardIndex))!;

    spine.holdAnswers();
    const answer = request.post(`${shufflerUrl}${move.path(moving.gameCardIndex).replace('GAME', gameId)}`);
    await expect.poll(() => spine.waitingForAnswer).toBe(1);
    spine.cardReturned(tableId, returned);
    await expect.poll(() => where(returned)).toBe('LookAt');
    spine.answer();

    expect((await answer).ok()).toBe(true);
    expect(await where(moving)).toBe(move.to);
    expect(await where(returned)).toBe('LookAt');
  });
}

test('a second play from the same page while the Spine is slow to hear about the first is refused as stale, and the first stands', async ({ request }) => {
  const gameId = await startGameAtTable(request, 'two quick plays');
  const html = await (await request.get(`${shufflerUrl}/game-section/${gameId}`)).text();
  const version = html.match(/data-expected-version="(\d+)"/)![1];
  const [first, second] = (await cardsOf(request, gameId)).cards.filter((c) => c.location.type === 'Hand');
  const play = (card: SavedCard) => request.post(`${shufflerUrl}/play-card/${gameId}/${card.gameCardIndex}`, { form: { 'expected-version': version } });

  spine.holdAnswers();
  const firstAnswer = play(first);
  await expect.poll(() => spine.waitingForAnswer).toBe(1);
  expect((await play(second)).status()).toBe(409);
  spine.answer();

  expect((await firstAnswer).ok()).toBe(true);
  const { cards } = await cardsOf(request, gameId);
  expect(cards[first.gameCardIndex].location.type).toBe('Table');
  expect(cards[second.gameCardIndex].location.type).toBe('Hand');
});
