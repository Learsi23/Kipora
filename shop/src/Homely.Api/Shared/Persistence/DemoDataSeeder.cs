using Microsoft.EntityFrameworkCore;

using Npgsql;

using Tiendaza.Api.Shared.MultiTenancy;

namespace Tiendaza.Api.Shared.Persistence;

/// <summary>
/// Fills an empty shop with a year of realistic data: 12 categories, 25 brands, 5,000
/// products and 40,000 orders (about 80,000 lines), with refunds and reviews. Enough rows
/// for indexes, pagination, the connection pool and the AI analyst to matter.
/// <para>
/// Plain SQL with generate_series, so it takes seconds instead of the minutes 120,000
/// EF inserts would. setseed() makes it deterministic: every run creates the same shop,
/// so the numbers in the guide and in the tests are the numbers you get.
/// </para>
/// </summary>
public sealed class DemoDataSeeder(AppDbContext db, ITenantContext tenant, ILogger<DemoDataSeeder> logger)
{
    public async Task SeedAsync(string demoCustomerEmail, CancellationToken ct = default)
    {
        if (await db.Products.AnyAsync(ct))
        {
            return;
        }

        var started = TimeProvider.System.GetTimestamp();
        db.Database.SetCommandTimeout(TimeSpan.FromMinutes(5));

        // One connection for the whole script: setseed() and the temporary tables live in the session.
        await db.Database.OpenConnectionAsync(ct);
        try
        {
            await using var transaction = await db.Database.BeginTransactionAsync(ct);
            await db.Database.ExecuteSqlRawAsync(Script, [
                new NpgsqlParameter("tenant", tenant.TenantId),
                new NpgsqlParameter("demo", demoCustomerEmail.ToLowerInvariant())
            ], ct);
            await transaction.CommitAsync(ct);
        }
        finally
        {
            await db.Database.CloseConnectionAsync();
        }

        logger.LogInformation("Demo data created in {Elapsed}.", TimeProvider.System.GetElapsedTime(started));
    }

    private const string Script = """
        SELECT setseed(0.42);

        INSERT INTO categories (id, tenant_id, name, slug, created_at)
        SELECT uuidv7(), @tenant, name, slug, now()
        FROM (VALUES ('Kitchen', 'kitchen'), ('Coffee & Tea', 'coffee-tea'), ('Candles', 'candles'), ('Textiles', 'textiles'),
                     ('Lighting', 'lighting'), ('Stationery', 'stationery'), ('Bath', 'bath'), ('Garden', 'garden'),
                     ('Storage', 'storage'), ('Tableware', 'tableware'), ('Kids', 'kids'), ('Outdoor', 'outdoor')) v(name, slug);

        INSERT INTO brands (id, tenant_id, name, slug, created_at)
        SELECT uuidv7(), @tenant, name, lower(name), now()
        FROM unnest(ARRAY['Nordvik', 'Fjällbo', 'Ljusa', 'Granhult', 'Solvik', 'Älvdal', 'Björkö', 'Havsdal', 'Linnea', 'Mossby',
                          'Ekholm', 'Vinterlund', 'Sjöbo', 'Rimfrost', 'Tallkrog', 'Lövsta', 'Bergkvist', 'Strandby', 'Vidablick',
                          'Kronvik', 'Ängsö', 'Dimma', 'Glimt', 'Saltholm', 'Kvarn']) AS name;

        -- 60 kinds of product, 20 styles, 10 finishes: 12,000 combinations, 5,000 of them on sale.
        CREATE TEMP TABLE seed_nouns ON COMMIT DROP AS
        SELECT c.id AS category_id, v.noun, v.base
        FROM (VALUES
            ('kitchen', 'Cutting Board', 249), ('kitchen', 'Mixing Bowl', 189), ('kitchen', 'Spice Jar', 59), ('kitchen', 'Apron', 199), ('kitchen', 'Oven Mitt', 99),
            ('coffee-tea', 'Mug', 129), ('coffee-tea', 'Teapot', 349), ('coffee-tea', 'Coffee Grinder', 599), ('coffee-tea', 'Pour-Over Set', 449), ('coffee-tea', 'Tea Tin', 89),
            ('candles', 'Pillar Candle', 79), ('candles', 'Scented Candle', 149), ('candles', 'Candle Holder', 199), ('candles', 'Tealight Set', 49), ('candles', 'Lantern', 399),
            ('textiles', 'Throw', 499), ('textiles', 'Cushion Cover', 179), ('textiles', 'Tea Towel', 69), ('textiles', 'Table Runner', 229), ('textiles', 'Rug', 899),
            ('lighting', 'Table Lamp', 799), ('lighting', 'Pendant Lamp', 1199), ('lighting', 'Floor Lamp', 1599), ('lighting', 'String Lights', 249), ('lighting', 'Lamp Shade', 349),
            ('stationery', 'Notebook', 119), ('stationery', 'Planner', 229), ('stationery', 'Pen Set', 149), ('stationery', 'Desk Tray', 199), ('stationery', 'Card Set', 89),
            ('bath', 'Bath Towel', 249), ('bath', 'Soap Dish', 99), ('bath', 'Bath Mat', 299), ('bath', 'Toothbrush Cup', 79), ('bath', 'Hand Soap', 89),
            ('garden', 'Plant Pot', 159), ('garden', 'Watering Can', 299), ('garden', 'Garden Gloves', 129), ('garden', 'Seed Box', 99), ('garden', 'Planter', 499),
            ('storage', 'Basket', 279), ('storage', 'Storage Box', 199), ('storage', 'Wall Shelf', 449), ('storage', 'Hook Rack', 179), ('storage', 'Jar', 69),
            ('tableware', 'Plate', 99), ('tableware', 'Bowl', 89), ('tableware', 'Glass', 79), ('tableware', 'Serving Tray', 349), ('tableware', 'Cutlery Set', 599),
            ('kids', 'Soft Toy', 199), ('kids', 'Building Blocks', 349), ('kids', 'Night Light', 249), ('kids', 'Kids Cup', 79), ('kids', 'Puzzle', 149),
            ('outdoor', 'Picnic Blanket', 399), ('outdoor', 'Thermos', 299), ('outdoor', 'Camping Mug', 149), ('outdoor', 'Folding Stool', 449), ('outdoor', 'Cooler Bag', 349)
        ) v(category, noun, base)
        JOIN categories c ON c.slug = v.category AND c.tenant_id = @tenant;

        CREATE TEMP TABLE seed_brands ON COMMIT DROP AS
        SELECT row_number() OVER (ORDER BY name) - 1 AS idx, id FROM brands WHERE tenant_id = @tenant;

        INSERT INTO products (id, tenant_id, sku, name, slug, description, price, stock, is_active, category_id, brand_id, created_at)
        SELECT uuidv7(), @tenant,
               'TZ-' || lpad(n::text, 5, '0'),
               name,
               lower(replace(name, ' ', '-')),
               'A ' || lower(style) || ' ' || lower(noun) || ' in ' || lower(finish) || '. Designed in Sweden, made to last.',
               round(base * (0.7 + random() * 0.9)) - 0.10,
               CASE WHEN random() < 0.04 THEN 0 WHEN random() < 0.08 THEN 1 + floor(random() * 4) ELSE 10 + floor(random() * 190) END,
               true, category_id,
               (SELECT id FROM seed_brands WHERE idx = n % 25),
               now() - make_interval(days => (random() * 400)::int)
        FROM (
            SELECT row_number() OVER (ORDER BY random()) AS n, s.style, f.finish, nn.noun, nn.base, nn.category_id,
                   s.style || ' ' || f.finish || ' ' || nn.noun AS name
            FROM seed_nouns nn
            CROSS JOIN unnest(ARRAY['Classic', 'Nordic', 'Rustic', 'Modern', 'Minimal', 'Vintage', 'Organic', 'Handmade', 'Compact', 'Deluxe',
                                    'Soft', 'Bold', 'Slim', 'Urban', 'Coastal', 'Alpine', 'Forest', 'Midnight', 'Sunny', 'Arctic']) AS s(style)
            CROSS JOIN unnest(ARRAY['Oak', 'Ash', 'Linen', 'Stone', 'Clay', 'Copper', 'Sage', 'Sand', 'Charcoal', 'Ivory']) AS f(finish)
        ) combos
        WHERE n <= 5000;

        -- A year of orders, more of them recently (power < 1 skews towards "now"),
        -- from 3,000 customers. Customer 1 is the demo account, so it has a history.
        CREATE TEMP TABLE seed_orders ON COMMIT DROP AS
        SELECT g AS n, uuidv7() AS id,
               now() - make_interval(secs => power(random(), 1.3) * 365 * 86400) AS created_at,
               CASE WHEN c = 1 THEN @demo ELSE 'customer' || c || '@example.com' END AS email, c,
               1 + floor(random() * random() * 4)::int AS line_count
        FROM generate_series(1, 40000) g, LATERAL (SELECT 1 + floor(random() * 3000)::int + g * 0 AS c) x;

        -- Popular products sell more: index = 5000 * random()^2 favours the first ones.
        CREATE TEMP TABLE seed_products ON COMMIT DROP AS
        SELECT row_number() OVER (ORDER BY random()) AS idx, id, sku, name, price FROM products WHERE tenant_id = @tenant;
        CREATE INDEX ON seed_products (idx);

        CREATE TEMP TABLE seed_lines ON COMMIT DROP AS
        SELECT DISTINCT ON (picks.order_id, p.id) picks.order_id, p.id AS product_id, p.sku, p.name, p.price,
               1 + floor(random() * random() * 3)::int AS quantity
        FROM (SELECT o.id AS order_id, 1 + floor(power(random(), 2) * 4999)::int AS pick
              FROM seed_orders o, generate_series(1, o.line_count) k) picks
        JOIN seed_products p ON p.idx = picks.pick;

        INSERT INTO orders (id, tenant_id, number, email, status, subtotal, shipping_cost, total, refunded,
                            ship_name, ship_line1, ship_postal_code, ship_city, ship_country, tracking_number, idempotency_key,
                            paid_at, shipped_at, delivered_at, cancelled_at, created_at)
        SELECT o.id, @tenant, nextval('order_numbers'), o.email, st.status, t.subtotal, t.shipping, t.subtotal + t.shipping, 0,
               'Customer ' || o.c, 'Storgatan ' || (1 + o.c % 90), (11000 + o.c % 900)::text,
               (ARRAY['Stockholm', 'Göteborg', 'Malmö', 'Uppsala', 'Västerås', 'Örebro', 'Linköping', 'Umeå', 'Lund', 'Visby'])[1 + o.c % 10], 'SE',
               CASE WHEN st.status IN ('Shipped', 'Delivered') THEN 'PN' || lpad(o.n::text, 9, '0') || 'SE' END,
               'seed-' || o.n,
               CASE WHEN st.status <> 'Cancelled' THEN o.created_at + interval '2 minutes' END,
               CASE WHEN st.status IN ('Shipped', 'Delivered') THEN o.created_at + interval '1 day' END,
               CASE WHEN st.status = 'Delivered' THEN o.created_at + interval '3 days' END,
               CASE WHEN st.status = 'Cancelled' THEN o.created_at + interval '31 minutes' END,
               o.created_at
        FROM seed_orders o
        JOIN (SELECT order_id, sum(price * quantity) AS subtotal, CASE WHEN sum(price * quantity) >= 499 THEN 0 ELSE 49 END AS shipping
              FROM seed_lines GROUP BY order_id) t ON t.order_id = o.id
        CROSS JOIN LATERAL (SELECT CASE
            WHEN random() < 0.02 THEN 'Cancelled'
            WHEN o.created_at > now() - interval '2 days' THEN CASE WHEN random() < 0.6 THEN 'Paid' ELSE 'Shipped' END
            WHEN o.created_at > now() - interval '5 days' THEN 'Shipped'
            ELSE 'Delivered' END AS status) st
        ORDER BY o.created_at;

        INSERT INTO order_lines (id, tenant_id, order_id, product_id, sku, name, unit_price, quantity, line_total)
        SELECT uuidv7(), @tenant, l.order_id, l.product_id, l.sku, l.name, l.price, l.quantity, l.price * l.quantity
        FROM seed_lines l JOIN orders o ON o.id = l.order_id;

        INSERT INTO payments (id, tenant_id, order_id, provider, reference, amount, status, created_at)
        SELECT uuidv7(), @tenant, o.id, 'fakepay', 'fp_seed_' || o.number, o.total,
               CASE WHEN o.status = 'Cancelled' THEN 'Failed' ELSE 'Succeeded' END, o.created_at
        FROM orders o WHERE o.tenant_id = @tenant;

        -- 1.5% of delivered orders got 30% back (something arrived damaged).
        WITH chosen AS (
            SELECT id, round(total * 0.3, 2) AS amount, delivered_at FROM orders
            WHERE tenant_id = @tenant AND status = 'Delivered' AND random() < 0.015)
        , refunded AS (
            INSERT INTO refunds (id, tenant_id, order_id, amount, reason, idempotency_key, created_at)
            SELECT uuidv7(), @tenant, id, amount, 'Arrived damaged', 'seed-refund-' || id, delivered_at + interval '1 day' FROM chosen
            RETURNING order_id, amount)
        UPDATE orders o SET refunded = r.amount FROM refunded r WHERE o.id = r.order_id;

        -- 30% of delivered orders were rated; most customers are happy.
        INSERT INTO reviews (id, tenant_id, order_id, rating, created_at)
        SELECT uuidv7(), @tenant, id,
               CASE WHEN x < 0.5 THEN 5 WHEN x < 0.8 THEN 4 WHEN x < 0.9 THEN 3 WHEN x < 0.96 THEN 2 ELSE 1 END,
               delivered_at + interval '4 days'
        FROM (SELECT id, delivered_at, random() AS x, random() AS pick FROM orders WHERE tenant_id = @tenant AND status = 'Delivered') d
        WHERE pick < 0.3;
        """;
}
