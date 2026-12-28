import { lazy, Suspense } from "react";
import { BrowserRouter, Route, Routes } from "react-router";
import { Loading } from "../components/ui/feedback";
import { useWorkspace } from "./api";
import { Missing } from "./parts";
import ConnectScreen from "./screens/ConnectScreen";
import ContextScreen from "./screens/ContextScreen";
import { InviteScreen, SignInScreen } from "./screens/entry";
import { HomeScreen, InboxScreen, InFlightScreen, NeedsYouScreen, NotificationsScreen } from "./screens/lists";
import ProjectScreen from "./screens/ProjectScreen";
import RequestsScreen from "./screens/RequestsScreen";
import SettingsScreen from "./screens/SettingsScreen";
import TopicScreen from "./screens/TopicScreen";
import TopicsScreen from "./screens/TopicsScreen";
import WorkScreen from "./screens/WorkScreen";
import Shell from "./Shell";

// Loaded only for the site's owner.
const AdminScreen = lazy(() => import("./screens/AdminScreen"));
const nothingHere = <Missing title="There's nothing at this address" />;

/** The server refuses everyone else by itself. This only keeps them from an empty screen. */
function Admin() {
  const { me } = useWorkspace();
  return me.user.admin ? <Suspense fallback={<Loading what="admin" />}><AdminScreen /></Suspense> : nothingHere;
}

/** Sign-in, invites and the workspace. The addresses are in emails and notifications, so they must keep working. */
export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<SignInScreen />} />
        <Route path="/invite/:token" element={<InviteScreen />} />
        <Route path="/app" element={<Shell />}>
          <Route index element={<HomeScreen />} />
          <Route path="inbox" element={<InboxScreen />} />
          <Route path="needs-you" element={<NeedsYouScreen />} />
          <Route path="in-flight" element={<InFlightScreen />} />
          <Route path="context" element={<ContextScreen />} />
          <Route path="topics" element={<TopicsScreen />} />
          <Route path="topics/:name" element={<TopicScreen />} />
          <Route path="requests" element={<RequestsScreen />} />
          <Route path="notifications" element={<NotificationsScreen />} />
          <Route path="connect" element={<ConnectScreen />} />
          <Route path="settings" element={<SettingsScreen />} />
          <Route path="projects/:slug" element={<ProjectScreen />} />
          <Route path="work/:id" element={<WorkScreen />} />
          <Route path="admin/*" element={<Admin />} />
          <Route path="*" element={nothingHere} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
