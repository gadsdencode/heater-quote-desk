export type LocalPurchaseOrder = {
  poNumber: string;
  test: true;
  status: "recorded_locally";
  sentToSupplier: false;
  deliverySink: "local_outbox";
  supplierLabel: "MPI";
  part: string;
  partDescription?: string;
  quantity: number;
  shipTo: Record<string, string>;
  orderReference: string;
  quoteId: string;
  paymentStatus?: "paid_simulated";
  paymentLabel?: string;
  subtotalCents?: number;
  currency?: "usd";
  dropShipInstructions: string;
  createdAt: string;
};

/**
 * Supplier delivery boundary. The only wired sink writes the local outbox.
 * There is no live MPI, email, or purchasing implementation.
 */
export interface SupplierDelivery {
  readonly sink: "local_outbox";
  deliver(order: LocalPurchaseOrder): Promise<{
    sink: "local_outbox";
    sent: false;
  }>;
}

export const localOutboxDelivery: SupplierDelivery = {
  sink: "local_outbox",
  async deliver() {
    return { sink: "local_outbox", sent: false };
  },
};

export function sandboxDelivery(): SupplierDelivery {
  return localOutboxDelivery;
}
