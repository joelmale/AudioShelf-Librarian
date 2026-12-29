import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseBlob } from "music-metadata";
import { analyzeCollection, hasCollectionLayout } from "./collectionAnalyzer.js";

vi.mock("music-metadata", () => ({ parseBlob: vi.fn() }));

let root: string;
type Tags = {
  title?: string;
  album?: string;
  artist?: string;
  albumartist?: string;
  composer?: string[];
  track?: { no: number; of?: number };
};

function write(file: string, contents: Tags | string = {}): string {
  const target = path.join(root, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, typeof contents === "string" ? contents : JSON.stringify(contents));
  return target;
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "asl-collection-"));
  vi.mocked(parseBlob).mockReset();
  vi.mocked(parseBlob).mockImplementation(async blob => {
    const contents = new TextDecoder().decode(await blob.slice().arrayBuffer());
    return { common: JSON.parse(contents), format: { duration: 10, trackInfo: [], tagTypes: [] }, native: {}, quality: { warnings: [] } };
  });
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("collection analyzer", () => {
  function longTracks() {
    vi.mocked(parseBlob).mockImplementation(async blob => ({
      common: JSON.parse(new TextDecoder().decode(await blob.slice().arrayBuffer())),
      format: { duration: 1800, tagTypes: [], trackInfo: [] }, native: {}, quality: { warnings: [] },
    }));
  }

  it("recovers disc and track numbers across a multi-disc narrated book without ID3 positions", async () => {
    longTracks();
    const album = "1976 - Interview With the Vampire (VC1 - read by Frank Muller)";
    const folder = "Anne Rice (v3 2026)/" + album + "/";
    for (const id of ["D02T01", "D01T02", "D01T01"]) {
      write(folder + id + " - Interview With the Vampire.mp3", { album, artist: "Anne Rice Vampire Chronicles" });
    }
    const result = await analyzeCollection(root);
    expect(result.unassigned).toEqual([]);
    expect(result.candidates).toMatchObject([{ title: "Interview With the Vampire", author: "Anne Rice",
      narrator: "Frank Muller", autoImportEligible: false, selectionEligible: true, requiresAllTracks: true }]);
    expect(result.candidates[0].files.map(file => path.basename(file).slice(0, 6))).toEqual(["D01T01", "D01T02", "D02T01"]);
  });

  it.each([
    ["Numbered", ["Numbered 1", "Numbered 2"]],
    ["Tape", ["Tape 1a-denoised", "Tape 1b", "Tape 2a", "Tape 2b_denoised"]],
    ["Catalog", ["54321_001_IN", "54321_002_P001", "54321_003_P001"]],
    ["Sections", ["Part I", "Part II", "Part III"]],
  ] as const)("proposes all %s tracks once, in physical order, for explicit confirmation", async (title, names) => {
    longTracks();
    const folder = title + " by A Writer (1993) Read by A Reader (v3 2026)";
    const files = names.map(name => folder + "/" + name + ".mp3");
    for (const file of [...files].reverse()) write(file, { album: title + " (1993) Unabr", artist: folder });
    expect(await analyzeCollection(root)).toMatchObject({ unassigned: [], candidates: [{
      title, author: "A Writer", narrator: "A Reader", files, selectionEligible: true, autoImportEligible: false,
    }] });
  });

  it("keeps incomplete tape sides and conflicting position tags in review", async () => {
    longTracks();
    for (const [title, numbers] of Object.entries({
      Gap: ["1a", "1b", "2b", "3a"], Missing: ["1a", "1b", "2a"], Repeated: ["1", "01"],
      Discs: ["1", "3"], Order: ["1", "2"],
    })) {
      for (const n of numbers) {
        const stem = title === "Discs" ? "D" + n + "T01 - Discs" : title + " " + n;
        write(title + " by Author Read by Reader/" + stem + ".mp3", {
          album: title, artist: "Author", track: title === "Order" ? { no: 3 - Number(n) } : undefined,
        });
      }
    }
    const preview = await analyzeCollection(root);
    expect(preview.candidates).toHaveLength(5);
    for (const book of preview.candidates) {
      expect(book).toMatchObject({ autoImportEligible: false, selectionEligible: false, reviewReason: expect.any(String) });
    }
  });

  it.each([
    { artist: "Reader" }, { artist: "Another Author" }, { album: "Other Book" }, { album: "Book (Abridged)" },
    { album: "Book read by Another Reader" }, { composer: ["Different Reader"] }, { track: { no: 1, of: 8 } },
  ])("does not preselect a narrated sequence with conflicting metadata %j", async tags => {
    longTracks();
    for (const n of [1, 2]) write("Book by Author Read by Reader/Book " + n + ".mp3", {
      album: "Book", artist: "Author", ...tags,
    });
    expect((await analyzeCollection(root)).candidates).toMatchObject([{ selectionEligible: false, autoImportEligible: false }]);
  });

  it("retains a numeric title unless the numbered filenames corroborate a release date", async () => {
    longTracks();
    for (const title of ["2001 A Space Odyssey", "1975 Swag"]) {
      const album = title + " (Unabr) Read by Reader";
      const base = title.endsWith("Swag") ? "Swag" : title;
      for (const i of [1, 2]) write("Author/" + album + "/" + base + " " + i + ".mp3", { album, artist: "Author" });
    }
    const { candidates } = await analyzeCollection(root);
    expect(candidates.map(c => c.title)).toEqual(["Swag", "2001 A Space Odyssey"]);
  });

  it("requires explicit book credits to agree, while letting chapters have individual names", async () => {
    longTracks();
    for (const album of ["Novel", "Conflict", "Wrong Reader"]) {
      for (const i of [1, 2]) write(album + " by Writer Read by Reader/0" + i + " Chapter.mp3", {
        album, artist: "Writer", track: { no: i, of: 2 },
        title: album === "Conflict" ? "Another title by Someone Else"
          : album === "Wrong Reader" ? "Wrong Reader by Writer Read by Another Reader" : "An ordinary chapter " + i,
      });
    }
    expect((await analyzeCollection(root)).candidates.filter(c => c.selectionEligible).map(c => c.title)).toEqual(["Novel"]);
  });

  it("recognizes dated releases in one versioned author pack while preserving titles containing a year", async () => {
    for (const name of ["1995 Novel", "1996 Another", "2001 A Space Odyssey", "2010 Odyssey Two"]) {
      const file = name.startsWith("2001") ? "2001 A Space Odyssey 1" : "Chapter 01";
      write("Writer (v3 2026)/" + name + " (read by Reader)/" + file + ".mp3",
        { artist: "Writer", album: name.startsWith("2010") ? name : undefined });
    }
    expect((await analyzeCollection(root)).candidates.map(c => c.title)).toEqual(["Novel", "Another", "2001 A Space Odyssey", "2010 Odyssey Two"]);
  });

  it("keeps sibling editions separate and out of bulk selection", async () => {
    longTracks();
    for (const edition of ["Unabr", "Abr"]) {
      for (const i of [1, 2]) write("Novel by Author " + edition + " Read by Reader/Novel " + i + ".mp3",
        { album: "Novel " + edition, artist: "Author" });
    }
    const { candidates } = await analyzeCollection(root);
    expect(candidates.map(c => c.title).sort()).toEqual(["Novel", "Novel (Abridged)"]);
    expect(candidates.every(c => !c.selectionEligible && c.files.length === 2)).toBe(true);
  });

  it("distinguishes a numbered anthology from individually credited stories", async () => {
    const album = "Stories by Contributors (Read by Reader)";
    for (const name of ["Stand By Me by Stephen King", "The Second by Writer Two 1", "The Second by Writer Two 2"]) {
      write(album + "/" + name + ".mp3", { album: "Stories", artist: album });
    }
    const pack = "1992 - Tales (2 short stories) Read by Reader";
    for (const name of ["00 Introduction", "01 Short 1a", "01 Short 1b", "02 Second", "03 Notes"]) {
      write(pack + "/" + name + ".mp3", { album: name.startsWith("01") ? "Short (Part of Tales)" : pack, artist: "Author" });
    }
    const { candidates, unassigned } = await analyzeCollection(root);
    expect(unassigned).toEqual([]);
    expect(candidates.map(c => [c.title, c.author, c.files.length])).toEqual([
      ["Tales (2 short stories)", "Author", 5], ["Stand By Me", "Stephen King", 1], ["The Second", "Writer Two", 2],
    ]);
    expect(candidates.every(c => !c.selectionEligible && !c.autoImportEligible && c.reviewReason)).toBe(true);
  });

  it.each([
    ["Nursery Crime", ["01 - The Big Over Easy", "02 - The Fourth Bear"]],
    ["Thursday Next", [
      "01 - The Eyre Affair", "02 - Lost in a Good Book", "03 - The Well of Lost Plots",
      "04 - Something Rotten", "05 - First Among Sequels", "06 - One of Our Thursdays Is Missing",
      "07 - The Woman Who Died a Lot",
    ]],
    ["The Last Dragonslayer", [
      "01 - The Last Dragonslayer", "02 - The Song of the Quarkbeast", "03 - The Eye of Zoltar",
    ]],
  ])("proposes one candidate per title within %s", async (series, titles) => {
    for (const book of titles) {
      const folder = series + "/" + book;
      for (const track of ["10", "02", "01"]) {
        write(folder + "/Tracks/" + track + " Chapter.mp3", { artist: "Jasper Fforde" });
      }
      write(folder + "/metadata.json");
      write(folder + "/cover.jpg");
    }
    const preview = await analyzeCollection(root);
    expect(preview.candidates).toHaveLength(titles.length);
    expect(preview.unassigned).toEqual([]);
    expect(preview.candidates.map(book => book.title)).toEqual(titles.map(title => title.slice(5)));
    for (const book of preview.candidates) {
      expect(book).toMatchObject({ author: "Jasper Fforde", duration: 30 });
      expect(book.files.map(file => path.basename(file))).toEqual(["01 Chapter.mp3", "02 Chapter.mp3", "10 Chapter.mp3"]);
      expect(book.extras.map(file => path.basename(file))).toEqual(["cover.jpg", "metadata.json"]);
    }
  });

  it.each([
    ["1984 by George Orwell (read by Frank Muller) (v3 2026)", "1984", "George Orwell", "Frank Muller"],
    ["A Map of the World by Jane Hamilton (1994) Read by Frank Muller (v3 2026)", "A Map of the World", "Jane Hamilton", "Frank Muller"],
    ["All Fall Down by Lee Gruenfeld (1994) Abr Read by Frank Muller (v3 2026)", "All Fall Down (Abridged)", "Lee Gruenfeld", "Frank Muller"],
    ["A Walk to Remember by Nicholas Sparks (1999) Read by Frank Muller [Hachette Audio Version] (v3 2026)",
      "A Walk to Remember [Hachette Audio Version]", "Nicholas Sparks", "Frank Muller"],
    ["Dalva by Jim Harrison (1988) read by Alyssa Bresnahan & Frank Muller (v3 2026)", "Dalva", "Jim Harrison", "Alyssa Bresnahan & Frank Muller"],
    ["1988 - The Queen of the Damned (VC3 - read by Frank Muller)", "The Queen of the Damned", "Tagged Author", "Frank Muller"],
    ["1984 - The Talisman (with Peter Straub - read by Frank Muller)", "The Talisman", "Tagged Author", "Frank Muller"],
    ["Mr Majestyk (Unabr) read by Frank Muller", "Mr Majestyk", "Tagged Author", "Frank Muller"],
    ["1982 - The Gunslinger (DT1 - original edition - read by Frank Muller)", "The Gunslinger [DT1 - original edition]", "Tagged Author", "Frank Muller"],
    ["1996 - The Green Mile (Cassette Rip) read by Frank Muller", "The Green Mile [Cassette Rip]", "Tagged Author", "Frank Muller"],
    ["Murder by Moonlight by Example Author (2001) Narrated by Example Narrator",
      "Murder by Moonlight", "Example Author", "Example Narrator"],
  ])("separates the book credits in %s", async (folder, title, author, narrator) => {
    write(folder + "/Chapter 01.mp3", {
      album: "Source Album", artist: "Tagged Author", track: { no: 1, of: 2 }, composer: ["Unrelated Composer"],
    });
    write(folder + "/Chapter 02.mp3", {
      album: "Source Album", artist: "Tagged Author", track: { no: 2, of: 2 }, composer: ["Unrelated Composer"],
    });
    expect((await analyzeCollection(root)).candidates).toMatchObject([{ title, author, narrator, autoImportEligible: false }]);
  });

  it("keeps a collection folder's credits off its individual recordings", async () => {
    const folder = "Collected by Pack Author (Read by Pack Narrator)/";
    write(folder + "First Recording.m4b", { title: "First Recording", artist: "Actual Author", composer: ["Actual Narrator"] });
    write(folder + "Second Recording.m4b", { title: "Second Recording", artist: "Other Author" });
    expect((await analyzeCollection(root)).candidates).toMatchObject([
      { title: "First Recording", author: "Actual Author", narrator: "Actual Narrator" },
      { title: "Second Recording", author: "Other Author", narrator: undefined },
    ]);
  });

  it("isolates an explicit series prefix and avoids inventing an author from a reader credit", async () => {
    write("Border Trilogy 1 All the Pretty Horses by Cormac McCarthy (1992) Read by Frank Muller/Chapter 01.mp3");
    write("Another Book (Read by Frank Muller)/Chapter 01.mp3", { artist: "Frank Muller" });
    write("How to Be Read by Millions.m4b", { artist: "Actual Author" });
    expect((await analyzeCollection(root)).candidates).toMatchObject([
      { title: "Another Book", author: "", narrator: "Frank Muller" },
      { title: "All the Pretty Horses", author: "Cormac McCarthy", series: "Border Trilogy", seriesNumber: 1 },
      { title: "How to Be Read by Millions", author: "Actual Author", narrator: undefined },
    ]);
  });

  it("uses a matching filename byline instead of an unrelated narrated anthology tag", async () => {
    write("1998 - Little Sisters (Prequel)/Little Sisters by Example Author (Prequel).mp3", {
      artist: "Legends by Anthology Contributors (Read by Anthology Narrator)",
    });
    expect((await analyzeCollection(root)).candidates).toMatchObject([{
      author: "Example Author", narrator: undefined, autoImportEligible: false,
    }]);
  });

  it("keeps author blank when the artist tag repeats a narrator-only title", async () => {
    const title = "Collected Stories of Oscar Wilde";
    write(title + " Read by Frank Muller (v3 2026)/Chapter 01.mp3", {
      artist: title + " Read by Frank Muller",
    });
    expect((await analyzeCollection(root)).candidates).toMatchObject([{ title, author: "", narrator: "Frank Muller" }]);
  });

  it("does not borrow credits through a Tracks wrapper when a sibling recording shares the parent", async () => {
    const parent = "Collection by Pack Author (Read by Pack Narrator)";
    write(parent + "/Tracks/01.mp3", { album: "First Story", artist: "First Author" });
    write(parent + "/Sibling/Second Story.m4b", { artist: "Second Author" });
    expect((await analyzeCollection(root)).candidates).toEqual(expect.arrayContaining([
      expect.objectContaining({ author: "First Author", narrator: undefined }),
      expect.objectContaining({ title: "Second Story", author: "Second Author", narrator: undefined }),
    ]));
  });

  it("combines a matching filename and folder credit without dropping the edition", async () => {
    write("Novel by Example Author (1994) Abr Read by Example Narrator [Publisher Version]/Novel (Read by Example Narrator).m4b");
    expect((await analyzeCollection(root)).candidates).toMatchObject([{
      title: "Novel (Abridged) [Publisher Version]", author: "Example Author", narrator: "Example Narrator",
    }]);
  });

  it("finds standalone MP3 books and leaves excerpts and multipart tracks unassigned", async () => {
    vi.mocked(parseBlob).mockImplementation(async blob => {
      const common = JSON.parse(new TextDecoder().decode(await blob.slice().arrayBuffer()));
      return { common, format: { duration: common.album === "Preview" ? 300 : 14_400, tagTypes: [], trackInfo: [] }, native: {}, quality: { warnings: [] } };
    });
    write("Kurt Vonnegut - Timequake (Unabridged).mp3", { title: "Timequake (Unabridged)", artist: "Kurt Vonnegut" });
    write("Charles J. Shields - And So It Goes Kurt Vonnegut A Life.mp3",
      { album: "And So It Goes (Unabridged)", title: "And So It Goes: Kurt Vonnegut: A Life", artist: "Charles J. Shields" });
    write("Kurt Vonnegut - Preview.mp3", { album: "Preview", artist: "Kurt Vonnegut" });
    write("Kurt Vonnegut - Multipart.mp3", { album: "Multipart", artist: "Kurt Vonnegut", track: { no: 1, of: 2 } });
    const result = await analyzeCollection(root);
    expect(result.candidates).toMatchObject([
      { title: "And So It Goes: Kurt Vonnegut: A Life", author: "Charles J. Shields", autoImportEligible: true },
      { title: "Timequake", author: "Kurt Vonnegut", autoImportEligible: true },
    ]);
    expect(result.unassigned).toEqual(["Kurt Vonnegut - Multipart.mp3", "Kurt Vonnegut - Preview.mp3"]);
  });

  it("requires matching album evidence and a gap-free sequence for folder auto-import", async () => {
    vi.mocked(parseBlob).mockImplementation(async blob => ({
      common: JSON.parse(new TextDecoder().decode(await blob.slice().arrayBuffer())),
      format: { duration: 1900, tagTypes: [], trackInfo: [] }, native: {}, quality: { warnings: [] },
    }));
    for (const track of [1, 2]) write("Good Book/" + track + ".mp3",
      { album: "Good Book", artist: "Author", track: { no: track, of: 2 } });
    for (const track of [1, 3]) write("Gap Book/" + track + ".mp3",
      { album: "Gap Book", artist: "Author", track: { no: track, of: 3 } });
    for (const track of [1, 2]) write("Unknown Total/" + track + ".mp3", { album: "Unknown Total", artist: "Author", track: { no: track } });
    const result = await analyzeCollection(root);
    expect(Object.fromEntries(result.candidates.map(book => [book.title, book.autoImportEligible])))
      .toEqual({ "Good Book": true, "Gap Book": false, "Unknown Total": false });
  });

  it("keeps all 55 separately named standalone recordings even when album tags match", async () => {
    const titles = ["Arcanum Unbounded", "The Emperor's Soul", "White Sand Volume One to Three",
      "Book A [Dramatized Adaptation]", "Book A",
      ...Array.from({ length: 50 }, (_, n) => "Novel " + (n + 10))];
    titles.forEach((title, n) => write((n % 2 ? "Series " + (n % 4) + "/" : "") + title + ".m4b",
      { album: n === 2 ? "White Sand Volume One" : "Arcanum Unbounded", title, artist: "Brandon Sanderson" }));
    write("book_asin_list.txt", Array.from({ length: 54 }, (_, n) => "Listing " + n).join("\n"));
    const preview = await analyzeCollection(root);

    expect(preview.candidates.map(book => book.title).sort()).toEqual(titles.sort());
    expect(preview.unassigned).toEqual([]);
    expect(preview.extras).toEqual(["book_asin_list.txt"]);
    expect(preview.candidates.find(book => book.title === "White Sand Volume One to Three")?.reviewReason).toBeTruthy();
    expect(new Set(preview.candidates.flatMap(book => book.files)).size).toBe(55);
  });

  it("keeps one book in numbered disc folders and orders disc before track", async () => {
    for (const disc of [10, 2]) {
      for (const track of [10, 2]) write("Novel/Disc " + disc + "/" + track + ".mp3");
    }
    const preview = await analyzeCollection(root);
    expect(preview.candidates).toMatchObject([{
      title: "Novel",
      files: ["Novel/Disc 2/2.mp3", "Novel/Disc 2/10.mp3", "Novel/Disc 10/2.mp3", "Novel/Disc 10/10.mp3"],
    }]);
  });

  it("leaves colliding cover and metadata filenames unassigned across discs", async () => {
    write("Novel/CD 1/01.mp3");
    write("Novel/CD 2/01.mp3");
    write("Novel/CD 1/Cover.jpg");
    write("Novel/CD 2/cover.jpg");
    write("Novel/CD 1/metadata.json");
    write("Novel/CD 2/metadata.json");
    write("Novel/front.png");
    const preview = await analyzeCollection(root);
    expect(preview.candidates).toMatchObject([{ title: "Novel", extras: ["Novel/front.png"] }]);
    expect(preview.extras).toEqual([
      "Novel/CD 1/Cover.jpg", "Novel/CD 1/metadata.json",
      "Novel/CD 2/cover.jpg", "Novel/CD 2/metadata.json",
    ]);
  });

  it("keeps matching M4B files in numbered disc folders together", async () => {
    const files = ["Novel/CD 2/Novel.m4b", "Novel/CD 1/Novel.m4b"].map(file => write(file));
    expect(hasCollectionLayout(files, root)).toBe(false);
    expect((await analyzeCollection(root)).candidates).toMatchObject([{
      title: "Novel", files: ["Novel/CD 1/Novel.m4b", "Novel/CD 2/Novel.m4b"],
    }]);
  });

  it("holds generic or conflicting flat tracks and groups corroborated audio tags", async () => {
    write("01.mp3");
    write("02.mp3", { album: "Unknown", artist: "Someone" });
    write("03.mp3", { album: "Separate Album", artist: "Other" });
    write("Novel_1.mp3", { album: "Great Novel", artist: "One Author", track: { no: 1 } });
    write("Novel_2.mp3", { album: "Great Novel", artist: "One Author", track: { no: 2 } });
    write("A-copy-1.mp3", { album: "Duplicate", artist: "Second Author", track: { no: 1 } });
    write("A-copy-2.mp3", { album: "Duplicate", artist: "Second Author", track: { no: 1 } });
    write("Other Title A.mp3", { album: "Same Album", artist: "One Author", track: { no: 1 } });
    write("Other Title B.mp3", { album: "Same Album", artist: "One Author", track: { no: 2 } });
    const preview = await analyzeCollection(root);
    expect(preview.candidates).toMatchObject([{ title: "Great Novel", files: ["Novel_1.mp3", "Novel_2.mp3"] }]);
    expect(preview.unassigned).toEqual(["01.mp3", "02.mp3", "03.mp3", "A-copy-1.mp3", "A-copy-2.mp3", "Other Title A.mp3", "Other Title B.mp3"]);
  });

  it("recognizes a complete audiobook when numbered album artists divide a continuous track sequence", async () => {
    const folder = "The Collected Case/";
    const tracks = [];
    for (const [index, section] of [[6, 3], [1, 1], [4, 2], [2, 1], [5, 3], [3, 2]]) {
      const number = String(index).padStart(3, "0");
      const file = folder + number + " - Example Author - The Case.mp3";
      write(file, { album: "The Case", title: "The Case " + number + "-006",
        artist: "Example Author", albumartist: "Example Author " + section, track: { no: index }, composer: ["Example Narrator"] });
      tracks.push(file);
    }
    const result = await analyzeCollection(root);
    expect(result.candidates).toMatchObject([{
      title: "The Case", author: "Example Author", narrator: "Example Narrator",
      files: tracks.sort(), requiresAllTracks: true, autoImportEligible: false,
    }]);
    expect(result.unassigned).toEqual([]);
  });

  it.each(["gap", "duplicate", "narrator", "total", "filename"])(
    "does not certify a continuous recording with conflicting %s evidence", async conflict => {
      for (let i = 1; i <= 4; i += 1) {
        if (conflict === "gap" && i === 3) continue;
        const track = conflict === "duplicate" && i === 3 ? 2 : i;
        const number = String(track).padStart(conflict === "duplicate" && i === 3 ? 2 : 3, "0");
        const total = conflict === "total" && i === 3 ? 8 : 4;
        const name = conflict === "filename" && i === 3 ? "The Adaptation" : "The Case";
        write("Pack/" + number + " - Example Author - " + name + ".mp3", {
          album: "The Case", title: "The Case " + number + "-" + total,
          artist: "Example Author", albumartist: "Example Author " + (i < 3 ? 1 : 2),
          track: { no: track }, composer: [conflict === "narrator" && i > 2 ? "Second Narrator" : "Narrator"],
        });
      }
      expect((await analyzeCollection(root)).candidates.some(book => book.requiresAllTracks)).toBe(false);
    });

  it("keeps explicit book parts together and distinguishes a recording from its edition", async () => {
    const paths = ["Novel Part 2 of 2.m4b", "Novel Part 1 of 2.m4b"].map(file => write(file));
    expect(hasCollectionLayout(paths, root)).toBe(false);
    const edition = write("Novel [Dramatized Adaptation].m4b");
    expect(hasCollectionLayout([...paths, edition], root)).toBe(true);
    const preview = await analyzeCollection(root);
    expect(preview.candidates).toMatchObject([
      { title: "Novel [Dramatized Adaptation]", files: ["Novel [Dramatized Adaptation].m4b"] },
      { title: "Novel", files: ["Novel Part 1 of 2.m4b", "Novel Part 2 of 2.m4b"] },
    ]);
  });

  it("does not read symlinks or include them in source fingerprints", async () => {
    const target = write("Title.m4b", { album: "Title" });
    fs.symlinkSync(target, path.join(root, "Link.m4b"), "file");
    const before = fs.statSync(target);
    const preview = await analyzeCollection(root);
    const after = fs.statSync(target);
    expect(preview.candidates).toMatchObject([{ files: ["Title.m4b"] }]);
    expect(preview.warnings).toEqual(["Skipped unsafe entry: Link.m4b"]);
    expect(preview.files).toHaveLength(1);
    expect(after).toMatchObject({ size: before.size, mtimeMs: before.mtimeMs, ctimeMs: before.ctimeMs });
    write("Title.m4b", { album: "Different content" });
    expect((await analyzeCollection(root)).fingerprint).not.toBe(preview.fingerprint);
  });

  it("extracts narrator from a narrator-only comment when composer is absent", async () => {
    write("Book/01.mp3", {
      album: "Beach Music",
      artist: "Pat Conroy",
      comment: [{ descriptor: "", text: "Read by Frank Muller" }],
    } as Tags);
    write("Book/02.mp3", {
      album: "Beach Music",
      artist: "Pat Conroy",
      comment: [{ descriptor: "", text: "Read by Frank Muller" }],
    } as Tags);
    const preview = await analyzeCollection(root);
    expect(preview.candidates).toMatchObject([
      { title: "Book", author: "Pat Conroy", narrator: "Frank Muller" },
    ]);
  });

  it("honors cancellation and bounds a metadata read without dropping a known filename", async () => {
    const totalBytes = 9 * 1024 * 1024;
    const target = write("Title.m4b");
    fs.truncateSync(target, totalBytes);
    const preview = await analyzeCollection(root);
    expect(preview.warnings).toEqual(["Could not read audio metadata: Title.m4b"]);
    expect(preview.candidates).toMatchObject([{ files: ["Title.m4b"] }]);
    const controller = new AbortController();
    controller.abort(new Error("Stopped"));
    await expect(analyzeCollection(root, { signal: controller.signal })).rejects.toThrow("Stopped");
  });
});
