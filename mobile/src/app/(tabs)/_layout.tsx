import { Tabs } from "expo-router";
import { AudioLines, LayoutList, Library, Menu } from "lucide-react-native";
import { ConnectionBanner } from "../../features/pairing/ConnectionBanner";
import { colors } from "../../ui/theme";

/** Primary navigation: the channel portfolio (home), Talk to DAVE, the Library, and More (settings). */
export default function TabsLayout() {
  return <>
    <ConnectionBanner />
    <Tabs screenOptions={{
      tabBarActiveTintColor: colors.accent,
      tabBarInactiveTintColor: colors.muted,
      headerTitleStyle: { color: colors.ink, fontWeight: "600" },
      headerShadowVisible: false,
      sceneStyle: { backgroundColor: colors.canvas },
    }}>
      <Tabs.Screen name="index" options={{ title: "Portfolio", tabBarIcon: ({ color, size }) => <LayoutList color={color} size={size} /> }} />
      <Tabs.Screen name="voice" options={{ title: "Talk", headerTitle: "Talk to DAVE", tabBarIcon: ({ color, size }) => <AudioLines color={color} size={size} /> }} />
      <Tabs.Screen name="meetings" options={{ title: "Library", tabBarIcon: ({ color, size }) => <Library color={color} size={size} /> }} />
      <Tabs.Screen name="more" options={{ title: "More", tabBarIcon: ({ color, size }) => <Menu color={color} size={size} /> }} />
    </Tabs>
  </>;
}
