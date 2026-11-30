import { Link, useRoute } from "wouter";
import { AppLayout } from "@/components/layout";
import { useGetCollege, getGetCollegeQueryKey } from "@workspace/api-client-react";
import { EventCard } from "@/components/event-card";
import { useState } from "react";
import { Building2 } from "lucide-react";

export default function CollegeDetail() {
  const [, params] = useRoute("/colleges/:id");
  const collegeId = parseInt(params?.id || "0");

  const { data: college, isLoading, error, refetch } = useGetCollege(collegeId, { query: { queryKey: getGetCollegeQueryKey(collegeId), enabled: !!collegeId, retry: false } });
  const [activeTab, setActiveTab] = useState<"upcoming" | "past">("upcoming");

  if (!collegeId || error) {
    const notFound = !collegeId || (error as any)?.status === 404 || (error as any)?.status === 400;
    return (
      <AppLayout>
        <div role="alert" className="flex-1 flex flex-col items-center justify-center gap-4 p-8 text-center">
          <h1 className="text-2xl font-display font-bold">{notFound ? "College not found" : "Could not load this college"}</h1>
          {notFound ? (
            <Link href="/" className="text-primary font-semibold hover:underline">Back to home</Link>
          ) : (
            <button onClick={() => refetch()} className="text-primary font-semibold hover:underline">Try again</button>
          )}
        </div>
      </AppLayout>
    );
  }

  if (isLoading || !college) {
    return <AppLayout><div className="flex-1 flex items-center justify-center"><div className="w-10 h-10 border-4 border-primary border-t-transparent rounded-full animate-spin"/></div></AppLayout>;
  }

  // Defensive: never crash the page if a list is missing from the response
  const upcomingEvents = college.upcomingEvents ?? [];
  const pastEvents = college.pastEvents ?? [];
  const events = activeTab === "upcoming" ? upcomingEvents : pastEvents;

  return (
    <AppLayout>
      <div className="w-full bg-secondary/50 border-b border-white/5 py-16">
        <div className="max-w-7xl mx-auto px-4 text-center flex flex-col items-center">
          <div className="w-20 h-20 bg-background rounded-2xl flex items-center justify-center border border-primary/20 shadow-[0_0_30px_-5px_hsl(var(--primary)/0.3)] mb-6">
            <Building2 className="w-10 h-10 text-primary" />
          </div>
          <h1 className="text-4xl md:text-5xl font-display font-bold text-white mb-4">{college.name}</h1>
          <p className="text-primary tracking-widest uppercase text-sm">Official College Page</p>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 py-12 w-full">
        <div className="flex justify-center gap-4 mb-12">
          <button 
            onClick={() => setActiveTab("upcoming")}
            className={`px-8 py-3 rounded-full text-sm font-semibold transition-all ${activeTab === 'upcoming' ? 'bg-primary text-primary-foreground' : 'bg-secondary text-muted-foreground hover:bg-white/5 hover:text-white'}`}
          >
            Upcoming Events ({upcomingEvents.length})
          </button>
          <button 
            onClick={() => setActiveTab("past")}
            className={`px-8 py-3 rounded-full text-sm font-semibold transition-all ${activeTab === 'past' ? 'bg-primary text-primary-foreground' : 'bg-secondary text-muted-foreground hover:bg-white/5 hover:text-white'}`}
          >
            Past Events ({pastEvents.length})
          </button>
        </div>

        {events.length === 0 ? (
          <div className="text-center py-20 glass-panel rounded-2xl">
            <p className="text-muted-foreground text-lg">No {activeTab} events found for this college.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
            {events.map(event => <EventCard key={event.id} event={event as any} />)}
          </div>
        )}
      </div>
    </AppLayout>
  );
}
