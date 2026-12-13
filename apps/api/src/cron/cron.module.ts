import { Module } from "@nestjs/common";
import { CronController } from "./cron.controller.js";
import { CronService } from "./cron.service.js";

@Module({
  controllers: [CronController],
  providers: [CronService],
  exports: [CronService],
})
export class CronModule {}
