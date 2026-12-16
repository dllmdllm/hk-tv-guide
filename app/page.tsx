import { TvGuide } from "./tv-guide";
import { hktDate } from "../lib/channels.mjs";

export default function Home() {
  return <TvGuide initialDate={hktDate()} />;
}
