// CORE §2.2. Stop the shared test cluster after the last database consumer.
import { afterAll } from "bun:test";
import { closeV5TestPgCluster } from "./helpers/pg-v5";

afterAll(() => closeV5TestPgCluster());
