-- The view and the saved queries of the ready-made demo board (morph demo --no-ai). A block starts with
-- "-- view: <name>" (a board view) or "-- name: <name> | <title>" (becomes data.<name> on the board).

-- view: paid_invoices
SELECT DISTINCT i.invoice_id, i.customer_id, c.name AS customer, c.country, i.plan, i.issued_on, i.list_price_eur, i.discounted_price_eur AS revenue
FROM invoices i
JOIN customers c USING (customer_id)
WHERE i.status = 'paid' AND NOT c.is_test

-- name: steps | From the plain sum to real revenue
WITH once AS (
  SELECT DISTINCT i.*, c.is_test FROM invoices i JOIN customers c USING (customer_id)
), totals AS (
  SELECT (SELECT sum(list_price_eur) FROM invoices) AS plain,
    sum(list_price_eur) AS copies_out,
    sum(list_price_eur) FILTER (WHERE status = 'paid') AS void_out,
    sum(list_price_eur) FILTER (WHERE status = 'paid' AND NOT is_test) AS tests_out,
    sum(discounted_price_eur) FILTER (WHERE status = 'paid' AND NOT is_test) AS revenue
  FROM once
)
SELECT 1 AS n, 'Sum of the price column' AS step, plain AS total, 0 AS removed FROM totals
UNION ALL SELECT 2, 'Without rows loaded twice', copies_out, plain - copies_out FROM totals
UNION ALL SELECT 3, 'Without void invoices', void_out, copies_out - void_out FROM totals
UNION ALL SELECT 4, 'Without test accounts', tests_out, void_out - tests_out FROM totals
UNION ALL SELECT 5, 'At the price people paid', revenue, tests_out - revenue FROM totals
ORDER BY n

-- name: facts | Key numbers
SELECT sum(revenue) AS revenue,
  sum(revenue) FILTER (WHERE issued_on >= DATE '2026-11-01' AND issued_on < DATE '2026-12-01') AS last_month,
  sum(revenue) FILTER (WHERE issued_on >= DATE '2025-11-01' AND issued_on < DATE '2025-12-01') AS year_before,
  count(DISTINCT customer_id) FILTER (WHERE issued_on >= DATE '2026-11-01' AND issued_on < DATE '2026-12-01') AS customers
FROM paid_invoices

-- name: monthly | Revenue per month and plan
SELECT CAST(date_trunc('month', issued_on) AS DATE) AS month, plan, sum(revenue) AS revenue
FROM paid_invoices
GROUP BY ALL
ORDER BY month, plan

-- name: countries | Revenue per country
SELECT country, sum(revenue) AS revenue, count(DISTINCT customer_id) AS customers
FROM paid_invoices
GROUP BY country
ORDER BY revenue DESC

-- name: customers | Largest customers
SELECT customer, any_value(country) AS country, arg_max(plan, issued_on) AS plan, sum(revenue) AS revenue, max(issued_on) AS last_invoice
FROM paid_invoices
GROUP BY customer_id, customer
ORDER BY revenue DESC, customer
LIMIT 200
