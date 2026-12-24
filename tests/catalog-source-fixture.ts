import { DatabaseSync } from "node:sqlite";

// The smallest Circle.ms main and image databases that the importer accepts:
// Comiket 108, one circle (WCID 9001), one map.

export function createCatalogMainFixture(path: string): void {
  const database = new DatabaseSync(path);
  database.exec(`
    CREATE TABLE ComiketInfoWC (comiketNo INTEGER, comiketName TEXT,
      cutSizeW INTEGER, cutSizeH INTEGER, cutOriginX INTEGER, cutOriginY INTEGER,
      cutOffsetX INTEGER, cutOffsetY INTEGER, map2SizeW INTEGER,
      map2SizeH INTEGER, map2OriginX INTEGER, map2OriginY INTEGER);
    CREATE TABLE ComiketDateWC (comiketNo INTEGER, id INTEGER, year INTEGER,
      month INTEGER, day INTEGER, weekday INTEGER);
    CREATE TABLE ComiketMapWC (comiketNo INTEGER, id INTEGER, name TEXT,
      filename TEXT, x2 INTEGER, y2 INTEGER, w2 INTEGER, h2 INTEGER,
      rotate INTEGER);
    CREATE TABLE ComiketAreaWC (comiketNo INTEGER, id INTEGER, mapId INTEGER,
      name TEXT, simpleName TEXT, x2 INTEGER, y2 INTEGER, w2 INTEGER, h2 INTEGER);
    CREATE TABLE ComiketBlockWC (comiketNo INTEGER, id INTEGER, areaId INTEGER,
      name TEXT);
    CREATE TABLE ComiketFloorWC (comiketNo INTEGER, id INTEGER, name TEXT,
      day INTEGER, mapId INTEGER);
    CREATE TABLE ComiketMappingWC (comiketNo INTEGER, day INTEGER,
      blockId INTEGER, mapId INTEGER, areaId INTEGER, floorId INTEGER);
    CREATE TABLE ComiketGenreWC (comiketNo INTEGER, id INTEGER, name TEXT,
      code INTEGER, day INTEGER);
    CREATE TABLE ComiketLayoutWC (comiketNo INTEGER, blockId INTEGER,
      spaceNo INTEGER, xpos2 INTEGER, ypos2 INTEGER, layout INTEGER,
      mapId INTEGER, hallId INTEGER);
    CREATE TABLE ComiketCircleWC (comiketNo INTEGER, id INTEGER, day INTEGER,
      blockId INTEGER, spaceNo INTEGER, spaceNoSub INTEGER, genreId INTEGER,
      circleName TEXT, circleKana TEXT, penName TEXT, bookName TEXT, url TEXT,
      description TEXT, updateId INTEGER);
    CREATE TABLE ComiketCircleExtend (comiketNo INTEGER, id INTEGER,
      WCId INTEGER, twitterURL TEXT, pixivURL TEXT);
    INSERT INTO ComiketInfoWC VALUES
      (108, 'Comic Market 108', 211, 300, 1, 2, 3, 4, 1000, 800, 10, 20);
    INSERT INTO ComiketDateWC VALUES (108, 1, 2026, 8, 15, 7);
    INSERT INTO ComiketMapWC VALUES (108, 1, 'East', 'east.png', 0, 0, 1000, 800, 0);
    INSERT INTO ComiketAreaWC VALUES (108, 1, 1, 'East 1', 'E1', 0, 0, 500, 400);
    INSERT INTO ComiketBlockWC VALUES (108, 1, 1, 'A');
    INSERT INTO ComiketFloorWC VALUES (108, 1, 'East day 1', 1, 1);
    INSERT INTO ComiketMappingWC VALUES (108, 1, 1, 1, 1, 1);
    INSERT INTO ComiketGenreWC VALUES
      (108, 1, 'Original', 100, 1),
      (108, 2, 'All days', 900, 0);
    INSERT INTO ComiketLayoutWC VALUES (108, 1, 1, 100, 200, 1, 1, 1);
    INSERT INTO ComiketCircleWC VALUES
      (108, 1, 1, 1, 1, 0, 1, 'Fixture Circle', 'fixture', 'Pen', 'Book',
       'https://example.com', 'Description', 4);
    INSERT INTO ComiketCircleExtend VALUES
      (108, 1, 9001, 'https://x.com/fixture', 'javascript:bad');
  `);
  database.close();
}

export function createCatalogImageFixture(
  path: string,
  bytes = Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00,
  ]),
): void {
  const database = new DatabaseSync(path);
  database.exec(`
    CREATE TABLE ComiketCircleImage (WCId INTEGER, width INTEGER,
      height INTEGER, type TEXT, size INTEGER, cutImage BLOB);
    CREATE TABLE ComiketCommonImage (name TEXT, width INTEGER,
      height INTEGER, type TEXT, size INTEGER, image BLOB);
  `);
  database
    .prepare(
      "INSERT INTO ComiketCircleImage VALUES (9001, 211, 300, 'png', ?, ?)",
    )
    .run(bytes.byteLength, bytes);
  database
    .prepare(
      "INSERT INTO ComiketCommonImage VALUES ('east.png', 1000, 800, 'png', ?, ?)",
    )
    .run(bytes.byteLength, bytes);
  database.close();
}
