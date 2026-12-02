CREATE DATABASE IF NOT EXISTS flooring_db;
USE flooring_db;

CREATE TABLE clients (
    client_id INT AUTO_INCREMENT PRIMARY KEY,
    first_name VARCHAR(50) NOT NULL,
    last_name VARCHAR(50) NOT NULL,
    address VARCHAR(255) NOT NULL,
    phone VARCHAR(20) NOT NULL,
    email VARCHAR(100) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    card_last_four CHAR(4),
    registered_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE products (
    product_id INT AUTO_INCREMENT PRIMARY KEY,
    product_name VARCHAR(100) NOT NULL,
    category VARCHAR(50) NOT NULL,
    brand VARCHAR(100),
    material VARCHAR(100),
    color VARCHAR(50),
    unit_price DECIMAL(10,2) NOT NULL,
    pricing_unit VARCHAR(30) NOT NULL DEFAULT 'sqft',
    dimensions VARCHAR(100),
    coverage_per_box DECIMAL(10,2),
    description TEXT,
    active BOOLEAN DEFAULT TRUE,
    CHECK (unit_price >= 0),
    CHECK (coverage_per_box > 0)
);

CREATE TABLE requests (
    request_id INT AUTO_INCREMENT PRIMARY KEY,
    client_id INT NOT NULL,
    service_address VARCHAR(255) NOT NULL,
    preferred_start_date DATE,
    preferred_end_date DATE,
    budget DECIMAL(12,2) NOT NULL,
    notes TEXT,
    status ENUM(
        'pending',
        'quoted',
        'negotiating',
        'accepted',
        'rejected',
        'canceled'
    ) DEFAULT 'pending',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    CHECK (budget >= 0),
    FOREIGN KEY (client_id) REFERENCES clients(client_id)
);

CREATE TABLE rooms (
    room_id INT AUTO_INCREMENT PRIMARY KEY,
    request_id INT NOT NULL,
    product_id INT NOT NULL,
    room_name VARCHAR(100) NOT NULL,
    length DECIMAL(10,2),
    width DECIMAL(10,2),
    square_footage DECIMAL(10,2) NOT NULL,
    current_flooring VARCHAR(100),
    removal_required BOOLEAN DEFAULT FALSE,
    installation_pattern VARCHAR(100),
    CHECK (square_footage > 0),
    FOREIGN KEY (request_id) REFERENCES requests(request_id),
    FOREIGN KEY (product_id) REFERENCES products(product_id)
);

CREATE TABLE photos (
    photo_id INT AUTO_INCREMENT PRIMARY KEY,
    request_id INT NOT NULL,
    photo_path VARCHAR(255) NOT NULL,
    photo_number INT NOT NULL,
    uploaded_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    CHECK (photo_number BETWEEN 1 AND 5),
    UNIQUE (request_id, photo_number),
    FOREIGN KEY (request_id) REFERENCES requests(request_id)
);

CREATE TABLE quotes (
    quote_id INT AUTO_INCREMENT PRIMARY KEY,
    request_id INT NOT NULL,
    version_number INT NOT NULL DEFAULT 1,
    quote_date DATETIME DEFAULT CURRENT_TIMESTAMP,
    material_cost DECIMAL(12,2) NOT NULL,
    labor_cost DECIMAL(12,2) NOT NULL,
    other_charges DECIMAL(12,2) DEFAULT 0,
    discount DECIMAL(12,2) DEFAULT 0,
    total_price DECIMAL(12,2) NOT NULL,
    installation_date DATE,
    installation_end_date DATE,
    notes TEXT,
    status ENUM(
        'pending',
        'accepted',
        'rejected',
        'superseded',
        'canceled'
    ) DEFAULT 'pending',
    accepted_at DATETIME,
    UNIQUE (request_id, version_number),
    CHECK (total_price >= 0),
    FOREIGN KEY (request_id) REFERENCES requests(request_id)
);

CREATE TABLE quote_items (
    quote_item_id INT AUTO_INCREMENT PRIMARY KEY,
    quote_id INT NOT NULL,
    product_id INT,
    room_id INT,
    item_type VARCHAR(50) NOT NULL,
    description VARCHAR(255) NOT NULL,
    quantity DECIMAL(12,2) NOT NULL,
    waste_percentage DECIMAL(5,2) DEFAULT 0,
    estimated_sqft DECIMAL(12,2),
    pricing_unit VARCHAR(30),
    unit_price DECIMAL(10,2) NOT NULL,
    subtotal DECIMAL(12,2) NOT NULL,
    CHECK (quantity > 0),
    CHECK (waste_percentage >= 0),
    FOREIGN KEY (quote_id) REFERENCES quotes(quote_id),
    FOREIGN KEY (product_id) REFERENCES products(product_id),
    FOREIGN KEY (room_id) REFERENCES rooms(room_id)
);

CREATE TABLE negotiations (
    negotiation_id INT AUTO_INCREMENT PRIMARY KEY,
    request_id INT NOT NULL,
    quote_id INT,
    sender ENUM('client', 'anna') NOT NULL,
    message TEXT NOT NULL,
    proposed_price DECIMAL(12,2),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (request_id) REFERENCES requests(request_id),
    FOREIGN KEY (quote_id) REFERENCES quotes(quote_id)
);

CREATE TABLE orders (
    order_id INT AUTO_INCREMENT PRIMARY KEY,
    request_id INT NOT NULL UNIQUE,
    quote_id INT NOT NULL UNIQUE,
    client_id INT NOT NULL,
    service_address VARCHAR(255) NOT NULL,
    agreed_price DECIMAL(12,2) NOT NULL,
    scheduled_date DATE,
    scheduled_end_date DATE,
    actual_installation_date DATE,
    completion_date DATE,
    completion_notes TEXT,
    status ENUM(
        'scheduled',
        'in_progress',
        'completed',
        'canceled'
    ) DEFAULT 'scheduled',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    CHECK (agreed_price >= 0),
    FOREIGN KEY (request_id) REFERENCES requests(request_id),
    FOREIGN KEY (quote_id) REFERENCES quotes(quote_id),
    FOREIGN KEY (client_id) REFERENCES clients(client_id)
);

CREATE TABLE order_items (
    order_item_id INT AUTO_INCREMENT PRIMARY KEY,
    order_id INT NOT NULL,
    product_id INT NOT NULL,
    room_id INT NOT NULL,
    room_name VARCHAR(100) NOT NULL,
    product_name VARCHAR(100) NOT NULL,
    planned_sqft DECIMAL(12,2) NOT NULL,
    installed_sqft DECIMAL(12,2),
    estimated_quantity DECIMAL(12,2) NOT NULL,
    actual_quantity DECIMAL(12,2),
    pricing_unit VARCHAR(30) NOT NULL DEFAULT 'sqft',
    unit_price DECIMAL(10,2) NOT NULL,
    CHECK (estimated_quantity > 0),
    CHECK (actual_quantity >= 0),
    CHECK (installed_sqft >= 0),
    FOREIGN KEY (order_id) REFERENCES orders(order_id),
    FOREIGN KEY (product_id) REFERENCES products(product_id),
    FOREIGN KEY (room_id) REFERENCES rooms(room_id)
);

CREATE TABLE bills (
    bill_id INT AUTO_INCREMENT PRIMARY KEY,
    order_id INT NOT NULL,
    version_number INT NOT NULL DEFAULT 1,
    bill_date DATETIME DEFAULT CURRENT_TIMESTAMP,
    material_cost DECIMAL(12,2) NOT NULL,
    labor_cost DECIMAL(12,2) NOT NULL,
    other_charges DECIMAL(12,2) DEFAULT 0,
    discount DECIMAL(12,2) DEFAULT 0,
    total_amount DECIMAL(12,2) NOT NULL,
    notes TEXT,
    status ENUM(
        'unpaid',
        'disputed',
        'paid',
        'superseded'
    ) DEFAULT 'unpaid',
    UNIQUE (order_id, version_number),
    CHECK (total_amount >= 0),
    FOREIGN KEY (order_id) REFERENCES orders(order_id)
);

CREATE TABLE bill_items (
    bill_item_id INT AUTO_INCREMENT PRIMARY KEY,
    bill_id INT NOT NULL,
    description VARCHAR(255) NOT NULL,
    quantity DECIMAL(12,2) DEFAULT 1,
    unit_price DECIMAL(10,2) NOT NULL,
    subtotal DECIMAL(12,2) NOT NULL,
    CHECK (quantity > 0),
    FOREIGN KEY (bill_id) REFERENCES bills(bill_id)
);

CREATE TABLE bill_responses (
    response_id INT AUTO_INCREMENT PRIMARY KEY,
    bill_id INT NOT NULL,
    sender ENUM('client', 'anna') NOT NULL,
    message TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (bill_id) REFERENCES bills(bill_id)
);

CREATE TABLE payments (
    payment_id INT AUTO_INCREMENT PRIMARY KEY,
    bill_id INT NOT NULL UNIQUE,
    amount DECIMAL(12,2) NOT NULL,
    payment_date DATETIME DEFAULT CURRENT_TIMESTAMP,
    payment_method VARCHAR(50) DEFAULT 'Credit Card',
    CHECK (amount >= 0),
    FOREIGN KEY (bill_id) REFERENCES bills(bill_id)
);