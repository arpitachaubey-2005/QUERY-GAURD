-- =============================================================================
-- QueryGuard Sample Seed Data (Synthetic E-Commerce Records)
-- Safe to re-run after schema.sql. No real personal or sensitive data is used.
-- =============================================================================

BEGIN;

-- 1. Customers (16 synthetic customers across cities and segments)
INSERT INTO customers (customer_id, full_name, email, city, country, segment, created_at) VALUES
(1,  'Aarav Sharma',      'aarav.sharma@example.com',      'Bengaluru', 'India', 'VIP',       '2025-01-10 09:15:00'),
(2,  'Priya Patel',       'priya.patel@example.com',       'Ahmedabad', 'India', 'Corporate', '2025-01-18 11:30:00'),
(3,  'Rohan Verma',       'rohan.verma@example.com',       'Delhi',     'India', 'Retail',    '2025-02-04 14:20:00'),
(4,  'Ananya Iyer',       'ananya.iyer@example.com',       'Chennai',   'India', 'VIP',       '2025-02-19 10:05:00'),
(5,  'Kabir Mehta',       'kabir.mehta@example.com',       'Mumbai',    'India', 'Corporate', '2025-03-08 16:45:00'),
(6,  'Sneha Nair',        'sneha.nair@example.com',        'Kochi',     'India', 'Retail',    '2025-03-22 12:10:00'),
(7,  'Vikram Singh',      'vikram.singh@example.com',      'Jaipur',    'India', 'Retail',    '2025-04-12 08:50:00'),
(8,  'Meera Joshi',       'meera.joshi@example.com',       'Pune',      'India', 'VIP',       '2025-05-03 15:30:00'),
(9,  'Arjun Kapoor',      'arjun.kapoor@example.com',      'Hyderabad', 'India', 'Corporate', '2025-05-25 17:00:00'),
(10, 'Divya Rao',         'divya.rao@example.com',         'Bengaluru', 'India', 'Retail',    '2025-06-14 13:40:00'),
(11, 'Siddharth Gupta',   'siddharth.gupta@example.com',   'Noida',     'India', 'Corporate', '2025-07-09 09:25:00'),
(12, 'Neha Kulkarni',     'neha.kulkarni@example.com',     'Pune',      'India', 'Retail',    '2025-08-19 11:55:00'),
(13, 'Aditya Bansal',     'aditya.bansal@example.com',     'Chandigarh','India', 'VIP',       '2025-09-04 18:10:00'),
(14, 'Kavya Reddy',       'kavya.reddy@example.com',       'Hyderabad', 'India', 'Retail',    '2025-10-11 10:30:00'),
(15, 'Nikhil Deshmukh',   'nikhil.deshmukh@example.com',   'Nagpur',    'India', 'Retail',    '2025-11-21 14:15:00'),
(16, 'Pooja Malhotra',    'pooja.malhotra@example.com',    'Mumbai',    'India', 'Corporate', '2026-01-06 09:40:00');

-- 2. Products (18 synthetic products across 5 categories)
INSERT INTO products (product_id, product_name, category, sku, unit_price, stock_quantity, is_active, created_at) VALUES
(1,  'ProBook 14 Laptop',            'Electronics', 'ELEC-LP-001', 1150.00, 25, TRUE,  '2025-01-05 09:00:00'),
(2,  'UltraView 27 4K Monitor',      'Electronics', 'ELEC-MN-002',  420.00, 40, TRUE,  '2025-01-05 09:05:00'),
(3,  'AirLite Wireless Mouse',       'Accessories', 'ACCS-MS-003',   39.99, 180,TRUE,  '2025-01-06 10:00:00'),
(4,  'MechKey RGB Mechanical Keybd', 'Accessories', 'ACCS-KB-004',  119.50, 95, TRUE,  '2025-01-06 10:15:00'),
(5,  'SoundPulse ANC Headphones',    'Audio',       'AUDI-HP-005',  229.00, 60, TRUE,  '2025-01-08 11:00:00'),
(6,  'StudioDock USB-C Hub',         'Accessories', 'ACCS-HB-006',   74.00, 140,TRUE,  '2025-01-10 12:00:00'),
(7,  'ErgoFlow Mesh Office Chair',   'Home Office', 'HOME-CH-007',  349.00, 30, TRUE,  '2025-01-12 09:30:00'),
(8,  'FlexRise Standing Desk',       'Home Office', 'HOME-DK-008',  599.00, 18, TRUE,  '2025-01-12 09:45:00'),
(9,  'PulseTrack Fitness Watch',     'Wearables',   'WEAR-WT-009',  199.00, 75, TRUE,  '2025-01-15 14:00:00'),
(10, 'SmartBand Lite',               'Wearables',   'WEAR-SB-010',   69.00, 150,TRUE,  '2025-01-15 14:15:00'),
(11, 'ClearCast USB Microphone',     'Audio',       'AUDI-MC-011',  135.00, 50, TRUE,  '2025-02-01 10:00:00'),
(12, 'BeamBar Monitor Light',        'Home Office', 'HOME-LT-012',   54.00, 110,TRUE,  '2025-02-05 11:20:00'),
(13, 'SwiftSSD 1TB NVMe Drive',      'Electronics', 'ELEC-SD-013',  109.00, 85, TRUE,  '2025-02-10 15:00:00'),
(14, 'PowerBank 20000mAh PD',        'Accessories', 'ACCS-PB-014',   49.00, 200,TRUE,  '2025-02-14 16:00:00'),
(15, 'DeskMat Wool Felt XL',         'Home Office', 'HOME-DM-015',   29.00, 220,TRUE,  '2025-03-01 09:00:00'),
(16, 'EchoMini Portable Speaker',    'Audio',       'AUDI-SP-016',   89.00, 90, TRUE,  '2025-03-10 13:00:00'),
(17, 'TabSlate 11 Tablet',           'Electronics', 'ELEC-TB-017',  549.00, 35, TRUE,  '2025-04-01 10:30:00'),
(18, 'Legacy Webcam HD 720p',        'Accessories', 'ACCS-WC-018',   34.00,  0, FALSE, '2025-01-02 08:00:00');

-- 3. Orders (36 orders spanning 2025 through Dec 2026; total_amount calculated below)
INSERT INTO orders (order_id, customer_id, order_date, status, shipping_city, total_amount) VALUES
(1,  1,  '2025-03-15 10:20:00', 'delivered',  'Bengaluru', 0.00),
(2,  2,  '2025-04-02 14:10:00', 'delivered',  'Ahmedabad', 0.00),
(3,  3,  '2025-04-18 09:45:00', 'delivered',  'Delhi',     0.00),
(4,  1,  '2025-05-11 16:30:00', 'delivered',  'Bengaluru', 0.00),
(5,  4,  '2025-06-05 11:15:00', 'delivered',  'Chennai',   0.00),
(6,  5,  '2025-06-22 13:50:00', 'delivered',  'Mumbai',    0.00),
(7,  6,  '2025-07-08 15:05:00', 'cancelled',  'Kochi',     0.00),
(8,  2,  '2025-07-27 12:40:00', 'delivered',  'Ahmedabad', 0.00),
(9,  8,  '2025-08-14 10:00:00', 'delivered',  'Pune',      0.00),
(10, 9,  '2025-09-02 17:20:00', 'delivered',  'Hyderabad', 0.00),
(11, 3,  '2025-09-19 14:35:00', 'delivered',  'Delhi',     0.00),
(12, 10, '2025-10-06 11:10:00', 'delivered',  'Bengaluru', 0.00),
(13, 11, '2025-10-25 16:00:00', 'delivered',  'Noida',     0.00),
(14, 1,  '2025-11-12 09:50:00', 'delivered',  'Bengaluru', 0.00),
(15, 13, '2025-11-28 18:15:00', 'delivered',  'Chandigarh',0.00),
(16, 4,  '2025-12-10 13:25:00', 'delivered',  'Chennai',   0.00),
(17, 5,  '2026-01-14 10:45:00', 'delivered',  'Mumbai',    0.00),
(18, 16, '2026-02-03 15:30:00', 'delivered',  'Mumbai',    0.00),
(19, 3,  '2026-02-20 12:00:00', 'delivered',  'Delhi',     0.00),
(20, 8,  '2026-03-11 11:20:00', 'delivered',  'Pune',      0.00),
(21, 12, '2026-04-04 14:55:00', 'delivered',  'Pune',      0.00),
(22, 14, '2026-05-09 16:10:00', 'cancelled',  'Hyderabad', 0.00),
(23, 2,  '2026-06-18 09:30:00', 'delivered',  'Ahmedabad', 0.00),
(24, 9,  '2026-07-07 13:45:00', 'delivered',  'Hyderabad', 0.00),
(25, 13, '2026-08-21 17:40:00', 'delivered',  'Chandigarh',0.00),
(26, 3,  '2026-09-12 10:15:00', 'delivered',  'Delhi',     0.00),
(27, 7,  '2026-10-03 15:25:00', 'delivered',  'Jaipur',    0.00),
(28, 16, '2026-10-29 11:50:00', 'delivered',  'Mumbai',    0.00),
(29, 1,  '2026-11-10 14:05:00', 'delivered',  'Bengaluru', 0.00),
(30, 4,  '2026-11-19 16:40:00', 'shipped',    'Chennai',   0.00),
(31, 5,  '2026-11-26 10:30:00', 'shipped',    'Mumbai',    0.00),
(32, 3,  '2026-12-01 12:20:00', 'delivered',  'Delhi',     0.00),
(33, 8,  '2026-12-04 09:45:00', 'processing', 'Pune',      0.00),
(34, 15, '2026-12-07 15:10:00', 'processing', 'Nagpur',    0.00),
(35, 11, '2026-12-09 11:05:00', 'pending',    'Noida',     0.00),
(36, 14, '2026-12-11 18:00:00', 'pending',    'Hyderabad', 0.00);

-- 4. Order Items (76 items; line_total = ROUND(quantity * unit_price * (1 - discount/100), 2))
INSERT INTO order_items (order_id, product_id, quantity, unit_price, discount_percent, line_total) VALUES
-- Order 1 (Aarav)
(1,  1, 1, 1150.00, 0.00, 1150.00),
(1,  3, 2,   39.99, 0.00,   79.98),
(1,  6, 1,   74.00, 0.00,   74.00),
-- Order 2 (Priya - Corporate bulk)
(2,  2, 3,  420.00, 5.00, 1197.00),
(2,  4, 3,  119.50, 5.00,  340.58),
-- Order 3 (Rohan)
(3,  3, 1,   39.99, 0.00,   39.99),
(3, 14, 1,   49.00, 0.00,   49.00),
-- Order 4 (Aarav)
(4,  8, 1,  599.00, 0.00,  599.00),
(4,  7, 1,  349.00, 0.00,  349.00),
-- Order 5 (Ananya)
(5,  5, 2,  229.00, 0.00,  458.00),
(5,  9, 1,  199.00, 0.00,  199.00),
-- Order 6 (Kabir - Corporate)
(6,  1, 2, 1150.00, 10.00,2070.00),
(6,  6, 2,   74.00, 0.00,  148.00),
-- Order 7 (Sneha - Cancelled)
(7, 17, 1,  549.00, 0.00,  549.00),
-- Order 8 (Priya)
(8,  7, 4,  349.00, 10.00,1256.40),
(8, 12, 4,   54.00, 0.00,  216.00),
-- Order 9 (Meera)
(9,  2, 1,  420.00, 0.00,  420.00),
(9, 11, 1,  135.00, 0.00,  135.00),
(9, 15, 1,   29.00, 0.00,   29.00),
-- Order 10 (Arjun)
(10, 1, 1, 1150.00, 0.00, 1150.00),
(10,13, 2,  109.00, 0.00,  218.00),
-- Order 11 (Rohan)
(11,10, 1,   69.00, 0.00,   69.00),
(11,15, 1,   29.00, 0.00,   29.00),
-- Order 12 (Divya)
(12, 5, 1,  229.00, 0.00,  229.00),
(12,16, 1,   89.00, 0.00,   89.00),
-- Order 13 (Siddharth)
(13, 8, 2,  599.00, 5.00, 1138.10),
(13, 4, 2,  119.50, 0.00,  239.00),
-- Order 14 (Aarav)
(14,17, 1,  549.00, 0.00,  549.00),
(14, 5, 1,  229.00, 0.00,  229.00),
-- Order 15 (Aditya - VIP)
(15, 1, 2, 1150.00, 5.00, 2185.00),
(15, 2, 2,  420.00, 5.00,  798.00),
-- Order 16 (Ananya)
(16, 7, 1,  349.00, 0.00,  349.00),
(16,12, 1,   54.00, 0.00,   54.00),
-- Order 17 (Kabir)
(17,13, 4,  109.00, 5.00,  414.20),
(17, 3, 4,   39.99, 0.00,  159.96),
-- Order 18 (Pooja)
(18, 2, 2,  420.00, 0.00,  840.00),
(18, 6, 2,   74.00, 0.00,  148.00),
-- Order 19 (Rohan)
(19,14, 2,   49.00, 0.00,   98.00),
-- Order 20 (Meera)
(20, 8, 1,  599.00, 0.00,  599.00),
(20, 9, 1,  199.00, 0.00,  199.00),
-- Order 21 (Neha)
(21,16, 1,   89.00, 0.00,   89.00),
(21,10, 1,   69.00, 0.00,   69.00),
-- Order 22 (Kavya - Cancelled)
(22, 5, 1,  229.00, 0.00,  229.00),
-- Order 23 (Priya)
(23, 1, 2, 1150.00, 5.00, 2185.00),
(23, 3, 5,   39.99, 10.00, 179.96),
-- Order 24 (Arjun)
(24,17, 2,  549.00, 5.00, 1043.10),
(24,11, 2,  135.00, 0.00,  270.00),
-- Order 25 (Aditya)
(25, 8, 2,  599.00, 0.00, 1198.00),
(25, 7, 2,  349.00, 0.00,  698.00),
-- Order 26 (Rohan)
(26, 3, 1,   39.99, 0.00,   39.99),
(26,12, 1,   54.00, 0.00,   54.00),
-- Order 27 (Vikram)
(27, 9, 1,  199.00, 0.00,  199.00),
(27,14, 1,   49.00, 0.00,   49.00),
-- Order 28 (Pooja)
(28, 1, 1, 1150.00, 0.00, 1150.00),
(28, 4, 2,  119.50, 0.00,  239.00),
-- Order 29 (Aarav)
(29, 2, 2,  420.00, 0.00,  840.00),
(29,13, 2,  109.00, 0.00,  218.00),
(29, 4, 1,  119.50, 0.00,  119.50),
-- Order 30 (Ananya)
(30,17, 1,  549.00, 0.00,  549.00),
(30, 6, 1,   74.00, 0.00,   74.00),
-- Order 31 (Kabir)
(31, 2, 3,  420.00, 5.00, 1197.00),
(31, 7, 2,  349.00, 0.00,  698.00),
-- Order 32 (Rohan)
(32,16, 1,   89.00, 0.00,   89.00),
(32,15, 2,   29.00, 0.00,   58.00),
-- Order 33 (Meera)
(33, 5, 1,  229.00, 0.00,  229.00),
(33,11, 1,  135.00, 0.00,  135.00),
-- Order 34 (Nikhil)
(34,10, 2,   69.00, 0.00,  138.00),
(34,14, 1,   49.00, 0.00,   49.00),
-- Order 35 (Siddharth)
(35,13, 3,  109.00, 0.00,  327.00),
(35, 6, 2,   74.00, 0.00,  148.00),
-- Order 36 (Kavya)
(36, 9, 1,  199.00, 0.00,  199.00),
(36, 3, 1,   39.99, 0.00,   39.99);

-- Synchronize orders.total_amount with exact sum of order_items.line_total
UPDATE orders o
SET total_amount = COALESCE(
    (SELECT ROUND(SUM(oi.line_total), 2)
     FROM order_items oi
     WHERE oi.order_id = o.order_id),
    0.00
);

-- Reset primary key sequences to max(id)
SELECT setval(pg_get_serial_sequence('customers', 'customer_id'), (SELECT MAX(customer_id) FROM customers));
SELECT setval(pg_get_serial_sequence('products', 'product_id'), (SELECT MAX(product_id) FROM products));
SELECT setval(pg_get_serial_sequence('orders', 'order_id'), (SELECT MAX(order_id) FROM orders));
SELECT setval(pg_get_serial_sequence('order_items', 'order_item_id'), (SELECT MAX(order_item_id) FROM order_items));

COMMIT;
