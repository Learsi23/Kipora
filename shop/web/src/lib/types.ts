// The API's response shapes (see the C# records in src/Tiendaza.Api).

export interface Paged<T> {
  items: T[];
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
  hasPrevious: boolean;
  hasNext: boolean;
}

export interface ProductListItem {
  id: string;
  sku: string;
  name: string;
  slug: string;
  price: number;
  inStock: boolean;
  category: string;
  brand: string;
}

export interface ProductDetail {
  id: string;
  sku: string;
  name: string;
  slug: string;
  description: string;
  price: number;
  stock: number;
  category: string;
  categorySlug: string;
  brand: string;
}

export interface Category {
  name: string;
  slug: string;
  products: number;
}

export interface CheckoutResponse {
  orderNumber: number;
  total: number;
  paymentReference: string;
  paymentUrl: string;
}

export interface OrderLine {
  sku: string;
  name: string;
  unitPrice: number;
  quantity: number;
  lineTotal: number;
}

export interface OrderView {
  number: number;
  status: OrderStatus;
  createdAt: string;
  subtotal: number;
  shippingCost: number;
  total: number;
  refunded: number;
  trackingNumber: string | null;
  shipName: string;
  shipCity: string;
  lines: OrderLine[];
}

export type OrderStatus = "Pending" | "Paid" | "Shipped" | "Delivered" | "Cancelled";

export interface OrderSummary {
  number: number;
  email: string;
  status: OrderStatus;
  createdAt: string;
  total: number;
  refunded: number;
  items: number;
}

export interface StaffOrderView {
  number: number;
  email: string;
  status: OrderStatus;
  createdAt: string;
  total: number;
  refunded: number;
  refundable: number;
  trackingNumber: string | null;
  paidAt: string | null;
  shippedAt: string | null;
  deliveredAt: string | null;
  lines: OrderLine[];
  refunds: { amount: number; reason: string; createdAt: string }[];
  emails: { to: string; subject: string; body: string; createdAt: string }[];
  rating: number | null;
}

export interface FakePayView {
  reference: string;
  amount: number;
  orderNumber: number;
  status: string;
}

export interface Dashboard {
  revenueToday: number;
  revenue7Days: number;
  revenue30Days: number;
  ordersToday: number;
  pendingPayment: number;
  awaitingShipment: number;
  lowStockProducts: number;
  averageRating30Days: number | null;
  refunded30Days: number;
}

export interface SalesSummary {
  from: string;
  to: string;
  groupBy: string;
  totals: { orders: number; revenue: number; refunded: number; averageOrder: number };
  rows: { key: string; orders: number; units: number; revenue: number }[];
}

export interface Approval {
  runId: string;
  agent: string;
  stepKey: string;
  tool: string;
  args: unknown;
  requestedAt: string;
}
