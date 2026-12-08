import { TvGuide } from "./tv-guide";

export default function Home() {
  const initialDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Hong_Kong", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  return <TvGuide initialDate={initialDate} />;
}
