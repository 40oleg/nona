import { Window, Element } from "nona:gui";

const repositories = new Element("dropdown", {
    accessibleName: "Repository / Репозиторий",
    width: "fill",
    items: [
        { id: "nona", label: "Nona" },
        { id: "пример", label: "Пример" },
        { id: "empty", label: "Empty repository" },
    ],
});
const branches = new Element("list", {
    accessibleName: "Branch / Ветка",
    width: "fill",
    height: 180,
    items: [],
});
const status = new Element("text", { text: "Choose a repository", height: 48 });
const choices = {
    nona: [
        { id: "main", label: "main" },
        { id: "release", label: "Release" },
    ],
    пример: [
        { id: "main", label: "Основная" },
        { id: "ветка", label: "Ветка разработки" },
    ],
    empty: [],
};
repositories.on("change", (event) => {
    branches.update({ items: choices[event.selectedId] || [] });
    status.update({
        text:
            "Repository: " +
            event.selectedId +
            "\nBranch: " +
            branches.properties.selectedId,
    });
});
branches.on("change", (event) => {
    status.update({
        text:
            "Repository: " +
            repositories.properties.selectedId +
            "\nBranch: " +
            event.selectedId,
    });
});
const window = new Window({ title: "Nona selection", width: 420, height: 340 });
window
    .setRoot(
        new Element("column", { padding: 16, gap: 12 }, [
            repositories,
            branches,
            status,
        ]),
    )
    .open();
