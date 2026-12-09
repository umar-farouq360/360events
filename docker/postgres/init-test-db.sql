-- Separate database so concurrency/race tests can truncate freely
-- without touching your dev data.
CREATE DATABASE threesixty_events_test;
