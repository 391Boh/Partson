// Compact rows across the server/client boundary. The catalog filter
// needs only three fields. Home also shows the group count in its details.
export type ProducerRow = [name: string, logo: string | null, productCount: number];
export type HomeProducerRow = [...ProducerRow, groupsCount: number];
