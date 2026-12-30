import type { Route } from "./+types/home";

export function meta(): Route.MetaDescriptors {
  return [
    { title: "Questionable Focus account" },
    { name: "description", content: "One account for every Questionable Focus app." },
  ];
}

export default function Home() {
  return (
    <>
      <h1 className="text-2xl font-semibold">Questionable Focus account</h1>
      <p className="mt-2 text-stone-700">Signing in to Questionable Focus apps is coming soon.</p>
    </>
  );
}
