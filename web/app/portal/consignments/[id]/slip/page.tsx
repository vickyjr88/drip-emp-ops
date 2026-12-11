import SlipClient from './slip-client';

type PageProps = { params: Promise<{ id: string }> };

export default async function PickupSlipPage({ params }: PageProps) {
  const { id } = await params;
  return <SlipClient consignmentId={id} />;
}
