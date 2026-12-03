# Flooring Project 2 relational schema

This design describes the `flooring_db` database defined in `database/schema.sql`.

**PK** = primary key. **FK** = foreign key. **UQ** = unique. All PKs are auto-incrementing `INT` columns and are inherently non-null. A dash means no explicit default or key is declared.

## Tables and constraints

### `clients`

| Attribute | Type | Nullable | Explicit default | Key |
| --- | --- | --- | --- | --- |
| `client_id` | `INT` | No | — | PK |
| `first_name` | `VARCHAR(50)` | No | — | — |
| `last_name` | `VARCHAR(50)` | No | — | — |
| `address` | `VARCHAR(255)` | No | — | — |
| `phone` | `VARCHAR(20)` | No | — | — |
| `email` | `VARCHAR(100)` | No | — | UQ |
| `password_hash` | `VARCHAR(255)` | No | — | — |
| `card_last_four` | `CHAR(4)` | Yes | — | — |
| `registered_at` | `DATETIME` | Yes | `CURRENT_TIMESTAMP` | — |

### `products`

| Attribute | Type | Nullable | Explicit default | Key |
| --- | --- | --- | --- | --- |
| `product_id` | `INT` | No | — | PK |
| `product_name` | `VARCHAR(100)` | No | — | — |
| `category` | `VARCHAR(50)` | No | — | — |
| `brand` | `VARCHAR(100)` | Yes | — | — |
| `material` | `VARCHAR(100)` | Yes | — | — |
| `color` | `VARCHAR(50)` | Yes | — | — |
| `unit_price` | `DECIMAL(10,2)` | No | — | — |
| `pricing_unit` | `VARCHAR(30)` | No | `'sqft'` | — |
| `dimensions` | `VARCHAR(100)` | Yes | — | — |
| `coverage_per_box` | `DECIMAL(10,2)` | Yes | — | — |
| `description` | `TEXT` | Yes | — | — |
| `active` | `BOOLEAN` | Yes | `TRUE` | — |

- CHECK `unit_price >= 0`.
- CHECK `coverage_per_box > 0`.

### `requests`

| Attribute | Type | Nullable | Explicit default | Key |
| --- | --- | --- | --- | --- |
| `request_id` | `INT` | No | — | PK |
| `client_id` | `INT` | No | — | FK → `clients.client_id` |
| `service_address` | `VARCHAR(255)` | No | — | — |
| `preferred_start_date` | `DATE` | Yes | — | — |
| `preferred_end_date` | `DATE` | Yes | — | — |
| `budget` | `DECIMAL(12,2)` | No | — | — |
| `notes` | `TEXT` | Yes | — | — |
| `status` | `ENUM( 'pending', 'quoted', 'negotiating', 'accepted', 'rejected', 'canceled' )` | Yes | `'pending'` | — |
| `created_at` | `DATETIME` | Yes | `CURRENT_TIMESTAMP` | — |

- CHECK `budget >= 0`.

### `rooms`

| Attribute | Type | Nullable | Explicit default | Key |
| --- | --- | --- | --- | --- |
| `room_id` | `INT` | No | — | PK |
| `request_id` | `INT` | No | — | FK → `requests.request_id` |
| `product_id` | `INT` | No | — | FK → `products.product_id` |
| `room_name` | `VARCHAR(100)` | No | — | — |
| `length` | `DECIMAL(10,2)` | Yes | — | — |
| `width` | `DECIMAL(10,2)` | Yes | — | — |
| `square_footage` | `DECIMAL(10,2)` | No | — | — |
| `current_flooring` | `VARCHAR(100)` | Yes | — | — |
| `removal_required` | `BOOLEAN` | Yes | `FALSE` | — |
| `installation_pattern` | `VARCHAR(100)` | Yes | — | — |

- CHECK `square_footage > 0`.

### `photos`

| Attribute | Type | Nullable | Explicit default | Key |
| --- | --- | --- | --- | --- |
| `photo_id` | `INT` | No | — | PK |
| `request_id` | `INT` | No | — | FK → `requests.request_id` |
| `photo_path` | `VARCHAR(255)` | No | — | — |
| `photo_number` | `INT` | No | — | — |
| `uploaded_at` | `DATETIME` | Yes | `CURRENT_TIMESTAMP` | — |

- Composite UQ on `(request_id, photo_number)`.
- CHECK `photo_number BETWEEN 1 AND 5`.

### `quotes`

| Attribute | Type | Nullable | Explicit default | Key |
| --- | --- | --- | --- | --- |
| `quote_id` | `INT` | No | — | PK |
| `request_id` | `INT` | No | — | FK → `requests.request_id` |
| `version_number` | `INT` | No | `1` | — |
| `quote_date` | `DATETIME` | Yes | `CURRENT_TIMESTAMP` | — |
| `material_cost` | `DECIMAL(12,2)` | No | — | — |
| `labor_cost` | `DECIMAL(12,2)` | No | — | — |
| `other_charges` | `DECIMAL(12,2)` | Yes | `0` | — |
| `discount` | `DECIMAL(12,2)` | Yes | `0` | — |
| `total_price` | `DECIMAL(12,2)` | No | — | — |
| `installation_date` | `DATE` | Yes | — | — |
| `installation_end_date` | `DATE` | Yes | — | — |
| `notes` | `TEXT` | Yes | — | — |
| `status` | `ENUM( 'pending', 'accepted', 'rejected', 'superseded', 'canceled' )` | Yes | `'pending'` | — |
| `accepted_at` | `DATETIME` | Yes | — | — |

- Composite UQ on `(request_id, version_number)`.
- CHECK `total_price >= 0`.

### `quote_items`

| Attribute | Type | Nullable | Explicit default | Key |
| --- | --- | --- | --- | --- |
| `quote_item_id` | `INT` | No | — | PK |
| `quote_id` | `INT` | No | — | FK → `quotes.quote_id` |
| `product_id` | `INT` | Yes | — | FK → `products.product_id` |
| `room_id` | `INT` | Yes | — | FK → `rooms.room_id` |
| `item_type` | `VARCHAR(50)` | No | — | — |
| `description` | `VARCHAR(255)` | No | — | — |
| `quantity` | `DECIMAL(12,2)` | No | — | — |
| `waste_percentage` | `DECIMAL(5,2)` | Yes | `0` | — |
| `estimated_sqft` | `DECIMAL(12,2)` | Yes | — | — |
| `pricing_unit` | `VARCHAR(30)` | Yes | — | — |
| `unit_price` | `DECIMAL(10,2)` | No | — | — |
| `subtotal` | `DECIMAL(12,2)` | No | — | — |

- CHECK `quantity > 0`.
- CHECK `waste_percentage >= 0`.

### `negotiations`

| Attribute | Type | Nullable | Explicit default | Key |
| --- | --- | --- | --- | --- |
| `negotiation_id` | `INT` | No | — | PK |
| `request_id` | `INT` | No | — | FK → `requests.request_id` |
| `quote_id` | `INT` | Yes | — | FK → `quotes.quote_id` |
| `sender` | `ENUM('client', 'anna')` | No | — | — |
| `message` | `TEXT` | No | — | — |
| `proposed_price` | `DECIMAL(12,2)` | Yes | — | — |
| `created_at` | `DATETIME` | Yes | `CURRENT_TIMESTAMP` | — |

### `orders`

| Attribute | Type | Nullable | Explicit default | Key |
| --- | --- | --- | --- | --- |
| `order_id` | `INT` | No | — | PK |
| `request_id` | `INT` | No | — | FK → `requests.request_id`, UQ |
| `quote_id` | `INT` | No | — | FK → `quotes.quote_id`, UQ |
| `client_id` | `INT` | No | — | FK → `clients.client_id` |
| `service_address` | `VARCHAR(255)` | No | — | — |
| `agreed_price` | `DECIMAL(12,2)` | No | — | — |
| `scheduled_date` | `DATE` | Yes | — | — |
| `scheduled_end_date` | `DATE` | Yes | — | — |
| `actual_installation_date` | `DATE` | Yes | — | — |
| `completion_date` | `DATE` | Yes | — | — |
| `completion_notes` | `TEXT` | Yes | — | — |
| `status` | `ENUM( 'scheduled', 'in_progress', 'completed', 'canceled' )` | Yes | `'scheduled'` | — |
| `created_at` | `DATETIME` | Yes | `CURRENT_TIMESTAMP` | — |

- CHECK `agreed_price >= 0`.

### `order_items`

| Attribute | Type | Nullable | Explicit default | Key |
| --- | --- | --- | --- | --- |
| `order_item_id` | `INT` | No | — | PK |
| `order_id` | `INT` | No | — | FK → `orders.order_id` |
| `product_id` | `INT` | No | — | FK → `products.product_id` |
| `room_id` | `INT` | No | — | FK → `rooms.room_id` |
| `room_name` | `VARCHAR(100)` | No | — | — |
| `product_name` | `VARCHAR(100)` | No | — | — |
| `planned_sqft` | `DECIMAL(12,2)` | No | — | — |
| `installed_sqft` | `DECIMAL(12,2)` | Yes | — | — |
| `estimated_quantity` | `DECIMAL(12,2)` | No | — | — |
| `actual_quantity` | `DECIMAL(12,2)` | Yes | — | — |
| `pricing_unit` | `VARCHAR(30)` | No | `'sqft'` | — |
| `unit_price` | `DECIMAL(10,2)` | No | — | — |

- CHECK `estimated_quantity > 0`.
- CHECK `actual_quantity >= 0`.
- CHECK `installed_sqft >= 0`.

### `bills`

| Attribute | Type | Nullable | Explicit default | Key |
| --- | --- | --- | --- | --- |
| `bill_id` | `INT` | No | — | PK |
| `order_id` | `INT` | No | — | FK → `orders.order_id` |
| `version_number` | `INT` | No | `1` | — |
| `bill_date` | `DATETIME` | Yes | `CURRENT_TIMESTAMP` | — |
| `material_cost` | `DECIMAL(12,2)` | No | — | — |
| `labor_cost` | `DECIMAL(12,2)` | No | — | — |
| `other_charges` | `DECIMAL(12,2)` | Yes | `0` | — |
| `discount` | `DECIMAL(12,2)` | Yes | `0` | — |
| `total_amount` | `DECIMAL(12,2)` | No | — | — |
| `notes` | `TEXT` | Yes | — | — |
| `status` | `ENUM( 'unpaid', 'disputed', 'paid', 'superseded' )` | Yes | `'unpaid'` | — |

- Composite UQ on `(order_id, version_number)`.
- CHECK `total_amount >= 0`.

### `bill_items`

| Attribute | Type | Nullable | Explicit default | Key |
| --- | --- | --- | --- | --- |
| `bill_item_id` | `INT` | No | — | PK |
| `bill_id` | `INT` | No | — | FK → `bills.bill_id` |
| `description` | `VARCHAR(255)` | No | — | — |
| `quantity` | `DECIMAL(12,2)` | Yes | `1` | — |
| `unit_price` | `DECIMAL(10,2)` | No | — | — |
| `subtotal` | `DECIMAL(12,2)` | No | — | — |

- CHECK `quantity > 0`.

### `bill_responses`

| Attribute | Type | Nullable | Explicit default | Key |
| --- | --- | --- | --- | --- |
| `response_id` | `INT` | No | — | PK |
| `bill_id` | `INT` | No | — | FK → `bills.bill_id` |
| `sender` | `ENUM('client', 'anna')` | No | — | — |
| `message` | `TEXT` | No | — | — |
| `created_at` | `DATETIME` | Yes | `CURRENT_TIMESTAMP` | — |

### `payments`

| Attribute | Type | Nullable | Explicit default | Key |
| --- | --- | --- | --- | --- |
| `payment_id` | `INT` | No | — | PK |
| `bill_id` | `INT` | No | — | FK → `bills.bill_id`, UQ |
| `amount` | `DECIMAL(12,2)` | No | — | — |
| `payment_date` | `DATETIME` | Yes | `CURRENT_TIMESTAMP` | — |
| `payment_method` | `VARCHAR(50)` | Yes | `'Credit Card'` | — |

- CHECK `amount >= 0`.

## Cardinality and participation

Each row below describes one declared foreign key. The parent side is optional for a child only when the FK is nullable. Parent rows can exist before any child is created. Foreign keys use the default referential behavior because the SQL declares no cascading actions.

| Parent → child (FK in child) | Parents per child | Children per parent |
| --- | --- | --- |
| `clients` → `requests.client_id` | 1 | 0–many |
| `requests` → `rooms.request_id` | 1 | 0–many |
| `products` → `rooms.product_id` | 1 | 0–many |
| `requests` → `photos.request_id` | 1 | 0–5 |
| `requests` → `quotes.request_id` | 1 | 0–many |
| `quotes` → `quote_items.quote_id` | 1 | 0–many |
| `products` → `quote_items.product_id` | 0–1 | 0–many |
| `rooms` → `quote_items.room_id` | 0–1 | 0–many |
| `requests` → `negotiations.request_id` | 1 | 0–many |
| `quotes` → `negotiations.quote_id` | 0–1 | 0–many |
| `requests` → `orders.request_id` | 1 | 0–1 |
| `quotes` → `orders.quote_id` | 1 | 0–1 |
| `clients` → `orders.client_id` | 1 | 0–many |
| `orders` → `order_items.order_id` | 1 | 0–many |
| `products` → `order_items.product_id` | 1 | 0–many |
| `rooms` → `order_items.room_id` | 1 | 0–many |
| `orders` → `bills.order_id` | 1 | 0–many |
| `bills` → `bill_items.bill_id` | 1 | 0–many |
| `bills` → `bill_responses.bill_id` | 1 | 0–many |
| `bills` → `payments.bill_id` | 1 | 0–1 |

## Design assumptions

- A request can cover several rooms. Each room selects one product, and the same product can be used in many rooms. This lets customers choose different flooring for different rooms.
- Quotes and bills have numbered versions so earlier prices stay available. A negotiation always belongs to a request and can refer to a specific quote. A bill response belongs to the bill version being discussed.
- An order stores the agreed price and service address. Its items store room and product names and estimated quantities so the order keeps a record of what was agreed.
- Payments are simulated. The client record holds the last four digits of the demo card. The payment record holds the amount, method, and date.

### What the database enforces

- The keys, nullability, defaults, enum values, and checks are listed above. The numbered photo slots limit each request to five photos. A request and a quote each have at most one linked order, and each bill version has at most one payment. A nullable column can still be NULL when it has a numeric check.
- Each foreign key checks that the referenced row exists. Keeping the client, request, quote, rooms, and items on the same project depends on the application using matching references.

### What the application enforces

- A new request needs at least one room with an active product. Customers enter a positive area or both positive dimensions. The website checks the order of preferred dates. Owners can upload JPG or PNG files up to 5 MB each while a request is pending.
- Accepting the latest pending quote on an open request records the acceptance and creates the order and its room items together. If a required material quantity is missing and cannot be calculated, the whole operation is rolled back.
- An order owner can pay the latest unpaid bill with a registered demo card or dispute that bill with an explanation. Payment records the full bill total and changes the bill status together. The application checks all bill versions so the order can only be paid once.
- The admin workflow must keep prior quote and bill versions and add replies to their histories. This preserves the record of what each side said and agreed to.
