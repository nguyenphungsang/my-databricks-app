import { createBrowserRouter, RouterProvider, NavLink, Outlet } from 'react-router';
import { useState } from 'react';
import { Button, Sheet, SheetContent, SheetHeader, SheetTitle, useIsMobile } from '@databricks/appkit-ui/react';
import { Bot, Clock, FileText, LayoutGrid, Menu, Tag } from 'lucide-react';
import { DashboardPage } from './pages/DashboardPage';
import { NotesPage } from './pages/NotesPage';
import { NoteDetailPage } from './pages/NoteDetailPage';
import { TagsPage } from './pages/TagsPage';
import { TimeTrackingPage } from './pages/TimeTrackingPage';
import { AssistantPage } from './pages/AssistantPage';

const navLinkClass = ({ isActive }: { isActive: boolean }) =>
  `inline-flex items-center gap-2 shrink-0 px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
    isActive
      ? 'bg-primary text-primary-foreground'
      : 'text-muted-foreground hover:bg-muted hover:text-foreground'
  }`;

const mobileNavLinkClass = ({ isActive }: { isActive: boolean }) =>
  `w-full inline-flex items-center gap-2 shrink-0 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
    isActive
      ? 'bg-primary text-primary-foreground'
      : 'text-muted-foreground hover:bg-muted hover:text-foreground'
  }`;

type NavLinkClassFn = (props: { isActive: boolean }) => string;

function NavLinks({ className, linkClass, onClick }: { className?: string; linkClass: NavLinkClassFn; onClick?: () => void }) {
  return (
    <nav className={className}>
      <NavLink to="/" end className={linkClass} onClick={onClick}>
        <LayoutGrid className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
        <span>Dashboard</span>
      </NavLink>
      <NavLink to="/notes" className={linkClass} onClick={onClick}>
        <FileText className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
        <span>Notes</span>
      </NavLink>
      <NavLink to="/tags" className={linkClass} onClick={onClick}>
        <Tag className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
        <span>Tags</span>
      </NavLink>
      <NavLink to="/time" className={linkClass} onClick={onClick}>
        <Clock className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
        <span>Time</span>
      </NavLink>
      <NavLink to="/assistant" className={linkClass} onClick={onClick}>
        <Bot className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
        <span>Assistant</span>
      </NavLink>
    </nav>
  );
}

function Layout() {
  const isMobile = useIsMobile();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  return (
    <div className="min-h-screen bg-background flex flex-col">
      <header className="border-b px-4 md:px-6 py-3 flex items-center gap-4">
        <h1 className="text-lg font-semibold text-foreground">Knowledge Base</h1>
        {/* Desktop nav — hidden below md breakpoint */}
        <NavLinks className="hidden md:flex gap-1" linkClass={navLinkClass} />
        {/* Mobile nav — visible below md breakpoint */}
        <div className="ml-auto md:hidden">
          {/* Gate on isMobile so the portaled sheet can't linger on desktop
              (replaces a set-state-in-effect reset). */}
          <Sheet open={mobileNavOpen && isMobile} onOpenChange={setMobileNavOpen}>
            <Button variant="ghost" size="icon" onClick={() => setMobileNavOpen(true)}>
              <Menu className="h-5 w-5" />
              <span className="sr-only">Open navigation</span>
            </Button>
            <SheetContent side="left">
              <SheetHeader>
                <SheetTitle>Navigation</SheetTitle>
              </SheetHeader>
              <NavLinks className="flex flex-col gap-1" linkClass={mobileNavLinkClass} onClick={() => setMobileNavOpen(false)} />
            </SheetContent>
          </Sheet>
        </div>
      </header>

      <main className="flex-1 p-4 md:p-6">
        <Outlet />
      </main>
    </div>
  );
}

const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { path: '/', element: <DashboardPage /> },
      { path: '/notes', element: <NotesPage /> },
      { path: '/notes/new', element: <NotesPage /> },
      { path: '/notes/:id', element: <NoteDetailPage /> },
      { path: '/tags', element: <TagsPage /> },
      { path: '/time', element: <TimeTrackingPage /> },
      { path: '/assistant', element: <AssistantPage /> },
    ],
  },
]);

export default function App() {
  return <RouterProvider router={router} />;
}
