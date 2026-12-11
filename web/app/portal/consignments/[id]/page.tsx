import ConsignmentDetailClient from './consignment-detail-client';

type PageProps = { params: Promise<{ id: string }> };

export default async function ConsignmentDetailPage({ params }: PageProps) {
  const { id } = await params;
  return <ConsignmentDetailClient consignmentId={id} />;
}
