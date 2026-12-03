USE flooring_db;

INSERT INTO products
(product_name, category, brand, material, color, unit_price, pricing_unit, dimensions, coverage_per_box)
VALUES
('Solid Oak Hardwood', 'Hardwood', 'Bruce', 'Oak', 'Natural', 7.50, 'sqft', NULL, NULL),
('Engineered Wood', 'Engineered Wood', 'Shaw', 'Oak', 'Brown', 6.25, 'sqft', NULL, NULL),
('Luxury Vinyl Plank', 'Vinyl', 'Lifeproof', 'Vinyl', 'Light Brown', 4.25, 'sqft', NULL, NULL),
('Laminate Flooring', 'Laminate', 'Pergo', 'Laminate', 'Gray', 3.50, 'sqft', NULL, NULL),
('Porcelain Tile', 'Tile', 'Daltile', 'Porcelain', 'White', 3.95, 'sqft', '12 x 24 inches', NULL),
('Ceramic Tile', 'Tile', 'Daltile', 'Ceramic', 'Beige', 2.75, 'sqft', '12 x 12 inches', NULL),
('Soft Carpet', 'Carpet', 'Mohawk', 'Polyester', 'Cream', 3.25, 'sqft', NULL, NULL);