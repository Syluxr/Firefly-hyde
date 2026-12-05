import { getSiteFavicons } from "@/utils/schema-image";

export async function GET(): Promise<Response> {
	return Response.json(await getSiteFavicons());
}
