import { Stack, useLocalSearchParams } from "expo-router";
import { ChannelScreen } from "../../features/channels/ChannelScreen";
import { channelIdParam } from "../../features/channels/model";
import { EmptyState, Panel, Screen } from "../../ui/primitives";

export default function ChannelRoute() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const channelId = channelIdParam(id);
  if (!channelId) return <Screen><Stack.Screen options={{ title: "Channel unavailable" }} />
    <Panel><EmptyState title="This channel is not in DAVE" message="The link is out of date." /></Panel></Screen>;
  return <ChannelScreen key={channelId} id={channelId} />;
}
