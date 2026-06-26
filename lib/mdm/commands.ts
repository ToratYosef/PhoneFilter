import { MdmCommandType, type Prisma } from "@/generated/prisma/client";
import {
  queueMdmCommand,
  sendQueuedMdmCommand,
} from "@/lib/mdm/apple-mdm-provider";

export async function queueAndSendAppRestrictions(input: {
  deviceId: string;
  payload: Prisma.InputJsonValue;
}) {
  const command = await queueMdmCommand({
    deviceId: input.deviceId,
    payload: input.payload,
    type: MdmCommandType.APP_RESTRICTIONS,
  });
  const delivery = await sendQueuedMdmCommand(command.id);

  return { command, delivery };
}
