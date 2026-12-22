import fs from 'node:fs';
import path from 'node:path';
import initSqlJs from 'sql.js';

// Tiny 4x4 valid PNG (vibrant blue-teal gradient-like square)
const SAMPLE_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAK0lEQVR4nGNg+M8ABYwMDAwMjIyMjAwMDIyMjIyMDAYGDAYGDAYGAwAAAP//AwBGqQERAAAAAElFTkSuQmCC',
  'base64'
);

async function main() {
  const SQL = await initSqlJs();
  const db = new SQL.Database();

  db.run(`
    PRAGMA foreign_keys = ON;
    PRAGMA user_version = 4;

    CREATE TABLE categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      parent_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      description TEXT
    );

    CREATE TABLE customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      country TEXT NOT NULL,
      tier TEXT NOT NULL DEFAULT 'free',
      created_at INTEGER NOT NULL,
      metadata_json TEXT
    );

    CREATE TABLE products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sku TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category_id INTEGER NOT NULL REFERENCES categories(id),
      price REAL NOT NULL,
      stock_qty INTEGER NOT NULL DEFAULT 0,
      rating REAL,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      total_amount REAL NOT NULL,
      ordered_at TEXT NOT NULL,
      notes TEXT
    );

    CREATE TABLE order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      quantity INTEGER NOT NULL,
      unit_price REAL NOT NULL
    );

    CREATE TABLE reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      stars INTEGER NOT NULL CHECK(stars BETWEEN 1 AND 5),
      comment TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE app_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      level TEXT NOT NULL,
      source TEXT NOT NULL,
      message TEXT NOT NULL,
      payload_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE assets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      data BLOB NOT NULL
    );

    CREATE TABLE settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) WITHOUT ROWID;

    CREATE INDEX idx_orders_customer ON orders(customer_id);
    CREATE INDEX idx_orders_status ON orders(status);
    CREATE INDEX idx_products_category ON products(category_id);
    CREATE INDEX idx_order_items_order ON order_items(order_id);
    CREATE UNIQUE INDEX idx_reviews_unique ON reviews(product_id, customer_id);

    CREATE VIEW order_summary AS
      SELECT
        o.id AS order_id,
        c.full_name AS customer,
        c.country,
        o.status,
        o.total_amount,
        COUNT(oi.id) AS line_items,
        o.ordered_at
      FROM orders o
      JOIN customers c ON c.id = o.customer_id
      LEFT JOIN order_items oi ON oi.order_id = o.id
      GROUP BY o.id;

    CREATE TRIGGER trg_order_default_note
      AFTER INSERT ON orders
      WHEN NEW.notes IS NULL
      BEGIN
        UPDATE orders SET notes = 'Standard fulfillment' WHERE id = NEW.id;
      END;
  `);

  // Seed categories
  const insertCat = db.prepare(
    'INSERT INTO categories (id, name, parent_id, description) VALUES (?, ?, ?, ?)'
  );
  const categories = [
    [1, 'Electronics', null, 'Hardware, audio, and accessories'],
    [2, 'Audio', 1, 'Headphones, speakers, microphones'],
    [3, 'Keyboards', 1, 'Mechanical keyboards and switches'],
    [4, 'Books', null, 'Technical and design books'],
    [5, 'Workspace', null, 'Desks, lamps, ergonomic gear'],
    [6, 'Monitors', 1, 'High-DPI displays and stands']
  ];
  for (const row of categories) insertCat.run(row);
  insertCat.free();

  // Seed customers (40)
  const countries = ['US', 'BR', 'DE', 'GB', 'JP', 'CA', 'NL', 'NZ'];
  const tiers = ['free', 'free', 'pro', 'pro', 'enterprise'];
  const insertCust = db.prepare(
    'INSERT INTO customers (email, full_name, country, tier, created_at, metadata_json) VALUES (?, ?, ?, ?, ?, ?)'
  );
  const baseEpoch = 1704067200; // 2024-01-01T00:00:00Z
  for (let i = 1; i <= 40; i++) {
    const country = countries[i % countries.length];
    const tier = tiers[i % tiers.length];
    const meta = JSON.stringify({
      referral: i % 3 === 0 ? 'newsletter' : i % 2 === 0 ? 'search' : 'direct',
      beta_features: i % 4 === 0,
      seats: tier === 'enterprise' ? 10 + (i % 25) : 1
    });
    insertCust.run([
      `user${i}@example.com`,
      `Customer ${String(i).padStart(2, '0')}`,
      country,
      tier,
      baseEpoch + i * 86400 * 5,
      i % 7 === 0 ? null : meta
    ]);
  }
  insertCust.free();

  // Seed products (24)
  const insertProd = db.prepare(
    'INSERT INTO products (sku, name, category_id, price, stock_qty, rating, is_active) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  const productNames = [
    'Studio Headphones', 'USB-C Condenser Mic', '75% Mechanical Keyboard', 'Tactile Switch Pack',
    'Designing Data Systems', 'TypeScript Handbook', '4K 27" Monitor', 'Desk Light Bar',
    'Ergonomic Wrist Rest', 'Wireless Trackpad', 'Bluetooth DAC', 'Open-Back Headphones',
    'Low-Profile Keycaps', 'SQLite Internals Guide', 'Monitor Arm', 'Acoustic Foam Kit',
    'Split Ergonomic Keyboard', 'Ultrawide 34" Display', 'Minimalist Desk Mat', 'Portable SSD 2TB',
    'GaN Charger 100W', 'Field Notes Pack', 'USB4 Dock', 'Laptop Stand'
  ];
  for (let i = 0; i < productNames.length; i++) {
    const catId = (i % 6) + 1;
    const price = Math.round((19 + ((i * 37) % 480) + 0.99) * 100) / 100;
    const stock = (i * 13) % 120;
    const rating = i % 5 === 0 ? null : Math.round((3.4 + ((i * 7) % 17) / 10) * 10) / 10;
    insertProd.run([
      `SKU-${String(1000 + i)}`,
      productNames[i],
      catId,
      price,
      stock,
      rating,
      i % 9 === 0 ? 0 : 1
    ]);
  }
  insertProd.free();

  // Seed orders (120) & order_items
  const statuses = ['paid', 'shipped', 'delivered', 'delivered', 'pending', 'refunded'];
  const insertOrder = db.prepare(
    'INSERT INTO orders (customer_id, status, total_amount, ordered_at, notes) VALUES (?, ?, ?, ?, ?)'
  );
  const insertItem = db.prepare(
    'INSERT INTO order_items (order_id, product_id, quantity, unit_price) VALUES (?, ?, ?, ?)'
  );

  for (let i = 1; i <= 120; i++) {
    const customerId = ((i * 7) % 40) + 1;
    const status = statuses[i % statuses.length];
    const month = String(((i - 1) % 12) + 1).padStart(2, '0');
    const day = String(((i * 3) % 28) + 1).padStart(2, '0');
    const orderedAt = `2026-${month}-${day}`;

    const itemCount = (i % 3) + 1;
    let total = 0;
    const pendingItems = [];
    for (let k = 0; k < itemCount; k++) {
      const prodId = ((i + k * 5) % productNames.length) + 1;
      const qty = (k + i) % 3 === 0 ? 2 : 1;
      const unitPrice = Math.round((19 + (((prodId - 1) * 37) % 480) + 0.99) * 100) / 100;
      total += qty * unitPrice;
      pendingItems.push([prodId, qty, unitPrice]);
    }
    total = Math.round(total * 100) / 100;

    insertOrder.run([
      customerId,
      status,
      total,
      orderedAt,
      i % 4 === 0 ? null : i % 5 === 0 ? 'Expedite via air courier' : null
    ]);
    for (const [prodId, qty, unitPrice] of pendingItems) {
      insertItem.run([i, prodId, qty, unitPrice]);
    }
  }
  insertOrder.free();
  insertItem.free();

  // Seed reviews
  const insertRev = db.prepare(
    'INSERT OR IGNORE INTO reviews (product_id, customer_id, stars, comment, created_at) VALUES (?, ?, ?, ?, ?)'
  );
  const comments = [
    'Build quality is outstanding.',
    'Works seamlessly on macOS and Linux.',
    'Good value for the price.',
    'Packaging could be better, product is solid.',
    'Instant favorite on my desk.',
    null
  ];
  for (let i = 1; i <= 55; i++) {
    const prodId = (i % productNames.length) + 1;
    const custId = ((i * 3) % 40) + 1;
    const stars = Math.min(5, Math.max(1, 2 + (i % 4)));
    insertRev.run([prodId, custId, stars, comments[i % comments.length], `2026-0${(i % 9) + 1}-15`]);
  }
  insertRev.free();

  // Seed app_logs including one long text cell (>2000 chars) to exercise truncation & lazy CellInspector
  const longTrace = Array.from(
    { length: 45 },
    (_, i) => `at worker.step${i} (/srv/app/pipeline.ts:${100 + i}:12)`
  ).join('\n');
  const insertLog = db.prepare(
    'INSERT INTO app_logs (level, source, message, payload_json, created_at) VALUES (?, ?, ?, ?, ?)'
  );
  const levels = ['info', 'info', 'info', 'warn', 'error', 'debug'];
  for (let i = 1; i <= 30; i++) {
    const level = levels[i % levels.length];
    const message =
      i === 1
        ? `Long stack trace captured for inspection:\n${longTrace}`
        : `Event #${i} processed by worker-${(i % 4) + 1}`;
    insertLog.run([
      level,
      i % 2 === 0 ? 'checkout' : 'indexer',
      message,
      JSON.stringify({ eventId: i, durationMs: (i * 17) % 420, ok: level !== 'error' }),
      `2026-12-${String((i % 28) + 1).padStart(2, '0')}T12:00:00Z`
    ]);
  }
  insertLog.free();

  // Seed assets (real PNG BLOB + raw binary BLOB + SVG BLOB)
  const insertAsset = db.prepare('INSERT INTO assets (name, mime_type, data) VALUES (?, ?, ?)');
  insertAsset.run(['badge.png', 'image/png', SAMPLE_PNG_BYTES]);
  insertAsset.run([
    'logo.svg',
    'image/svg+xml',
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80" viewBox="0 0 80 80"><rect width="80" height="80" rx="14" fill="#2563eb"/><circle cx="40" cy="40" r="22" fill="#e6edf3"/></svg>'
    )
  ]);
  insertAsset.run([
    'header.bin',
    'application/octet-stream',
    Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x00, 0x01, 0x02, 0x03, 0x48, 0x45, 0x4c, 0x4c, 0x4f, 0x21])
  ]);
  insertAsset.free();

  // Seed WITHOUT ROWID settings table
  const insertSetting = db.prepare(
    'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)'
  );
  insertSetting.run(['theme', 'dark', '2026-12-01T00:00:00Z']);
  insertSetting.run(['currency', 'USD', '2026-12-01T00:00:00Z']);
  insertSetting.run(['tax_rate', '0.15', '2026-12-10T09:30:00Z']);
  insertSetting.free();

  const outDir = path.resolve('samples');
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'demo.sqlite');
  fs.writeFileSync(outPath, db.export());
  db.close();

  const stat = fs.statSync(outPath);
  console.log(`Created ${path.relative(process.cwd(), outPath)} (${stat.size} bytes)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
