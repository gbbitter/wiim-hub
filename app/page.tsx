import { Header } from "@/components/header";
import { ReleaseList } from "@/components/release-list";

export default function Home() {
  return (
    <div className="min-h-screen bg-background">
      <Header />

      <main className="container mx-auto px-4 py-6 pb-24 md:pb-8">
        <div className="max-w-2xl mx-auto">
          <div className="mb-8">
            <h2 className="text-2xl md:text-3xl font-bold text-foreground text-balance">
              Nieuwste Releases
            </h2>
            <p className="text-muted-foreground mt-2 text-pretty">
              Ontdek de laatste album- en singlereleases met reviews van de
              beste muziekblogs
            </p>
          </div>

          <ReleaseList />
        </div>
      </main>

      <footer className="border-t border-border py-6">
        <div className="container mx-auto px-4 text-center text-sm text-muted-foreground">
          <p>
            Data van{" "}
            <a
              href="https://pitchfork.com"
              target="_blank"
              rel="noopener noreferrer"
              className="text-accent hover:underline"
            >
              Pitchfork
            </a>
            ,{" "}
            <a
              href="https://www.stereogum.com"
              target="_blank"
              rel="noopener noreferrer"
              className="text-accent hover:underline"
            >
              Stereogum
            </a>{" "}
            en meer
          </p>
        </div>
      </footer>
    </div>
  );
}
