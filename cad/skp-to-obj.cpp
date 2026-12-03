#include <SketchUpAPI/sketchup.h>
#include <SketchUpAPI/geometry.h>
#include <SketchUpAPI/model/model.h>
#include <SketchUpAPI/model/entities.h>
#include <SketchUpAPI/model/drawing_element.h>
#include <SketchUpAPI/model/component_definition.h>
#include <SketchUpAPI/model/component_instance.h>
#include <SketchUpAPI/model/group.h>
#include <SketchUpAPI/model/face.h>
#include <SketchUpAPI/model/layer.h>
#include <SketchUpAPI/model/material.h>
#include <SketchUpAPI/color.h>
#include <SketchUpAPI/model/mesh_helper.h>
#include <SketchUpAPI/unicodestring.h>

#include <algorithm>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <locale>
#include <stdexcept>
#include <string>
#include <vector>

namespace {

constexpr std::size_t maxTriangles = 2'000'000;
constexpr double metersPerInch = 0.0254;
const SUTransformation identity{{1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1}};
constexpr std::size_t maxDepth = 64;

void check(SUResult status, const char* operation) {
    if (status != SU_ERROR_NONE) {
        throw std::runtime_error(std::string(operation) + " (code SketchUp " + std::to_string(status) + ").");
    }
}

struct Session {
    Session() { SUInitialize(); }
    ~Session() { SUTerminate(); }
};

struct Model {
    SUModelRef ref = SU_INVALID;
    ~Model() { if (SUIsValid(ref)) SUModelRelease(&ref); }
};

struct FaceMesh {
    SUMeshHelperRef ref = SU_INVALID;
    ~FaceMesh() { if (SUIsValid(ref)) SUMeshHelperRelease(&ref); }
};

struct SdkString {
    SUStringRef ref = SU_INVALID;
    SdkString() { check(SUStringCreate(&ref), "Allocation du nom"); }
    ~SdkString() { SUStringRelease(&ref); }

    std::string text() const {
        std::size_t bytes, copied;
        check(SUStringGetUTF8Length(ref, &bytes), "Longueur du nom");
        std::vector<char> buffer(bytes + 1);
        check(SUStringGetUTF8(ref, buffer.size(), buffer.data(), &copied), "Lecture du nom");
        return std::string(buffer.data());
    }
};

template<typename Ref, typename Count, typename Get>
std::vector<Ref> entities(SUEntitiesRef parent, Count count, Get get) {
    std::size_t length, copied;
    check(count(parent, &length), "Comptage des entités");
    if (length == 0) return {};
    if (length > maxTriangles) throw std::runtime_error("Le modèle contient trop d’entités.");
    std::vector<Ref> result(length);
    check(get(parent, length, result.data(), &copied), "Lecture des entités");
    result.resize(copied);
    return result;
}

bool visible(SUDrawingElementRef element) {
    bool hidden = false;
    check(SUDrawingElementGetHidden(element, &hidden), "Visibilité de l’entité");
    if (hidden) return false;
    SULayerRef layer = SU_INVALID;
    if (SUDrawingElementGetLayer(element, &layer) != SU_ERROR_NONE || SUIsInvalid(layer)) return true;
    bool layerVisible = true;
    check(SULayerGetVisibility(layer, &layerVisible), "Visibilité de la balise");
    return layerVisible;
}

SUMaterialRef inheritedMaterial(SUDrawingElementRef element, SUMaterialRef fallback) {
    SUMaterialRef result = SU_INVALID;
    if (SUDrawingElementGetMaterial(element, &result) == SU_ERROR_NONE && SUIsValid(result)) return result;
    return fallback;
}

std::string objName(std::string name) {
    for (char& character : name) {
        if ((character >= 0 && character < 32) || character == '#') character = ' ';
    }
    return name.find_first_not_of(' ') == std::string::npos ? "Objet SketchUp" : name;
}

class ObjWriter {
    std::ostream& output;
    std::size_t vertexOffset = 1;
    std::size_t triangleCount = 0;

    void writeFace(SUFaceRef face, const SUTransformation& transform, bool mirrored, SUMaterialRef parentMaterial) {
        FaceMesh mesh;
        check(SUMeshHelperCreate(&mesh.ref, face), "Triangulation de la face");
        std::size_t vertexCount, count, copied;
        check(SUMeshHelperGetNumVertices(mesh.ref, &vertexCount), "Comptage des sommets");
        check(SUMeshHelperGetNumTriangles(mesh.ref, &count), "Comptage des triangles");
        if (count == 0) return;
        if (count > maxTriangles - triangleCount || vertexCount > maxTriangles * 3) {
            throw std::runtime_error("Le modèle dépasse la limite de 2 millions de triangles.");
        }

        SUMaterialRef material = SU_INVALID;
        const auto faceMaterialStatus = SUFaceGetFrontMaterial(face, &material);
        if (faceMaterialStatus != SU_ERROR_NONE || SUIsInvalid(material)) material = parentMaterial;
        SUColor color{129, 151, 165, 255};
        if (SUIsValid(material)) SUMaterialGetColor(material, &color);
        std::vector<SUPoint3D> vertices(vertexCount);
        check(SUMeshHelperGetVertices(mesh.ref, vertexCount, vertices.data(), &copied), "Lecture des sommets");
        if (copied != vertexCount) throw std::runtime_error("Table de sommets incomplète.");
        for (auto& position : vertices) {
            check(SUPoint3DTransform(&transform, &position), "Transformation d’un sommet");
            if (!std::isfinite(position.x) || !std::isfinite(position.y) || !std::isfinite(position.z)) {
                throw std::runtime_error("Le modèle contient des coordonnées non valides.");
            }
            // SketchUp stores inches with Z up. Atelier BIM imports OBJ in meters, Y up.
            output << "v " << position.x * metersPerInch << ' ' << position.z * metersPerInch << ' ' << -position.y * metersPerInch
                   << ' ' << color.red / 255.0 << ' ' << color.green / 255.0 << ' ' << color.blue / 255.0 << '\n';
        }

        std::vector<std::size_t> indices(count * 3);
        check(SUMeshHelperGetVertexIndices(mesh.ref, indices.size(), indices.data(), &copied), "Lecture des indices");
        if (copied != indices.size()) throw std::runtime_error("Table des triangles incomplète.");
        for (std::size_t i = 0; i < indices.size(); i += 3) {
            if (indices[i] >= vertexCount || indices[i + 1] >= vertexCount || indices[i + 2] >= vertexCount) {
                throw std::runtime_error("Indice de sommet hors limites.");
            }
            const auto first = vertexOffset + indices[i];
            const auto second = vertexOffset + indices[i + 1];
            const auto third = vertexOffset + indices[i + 2];
            output << "f " << first << ' ' << (mirrored ? third : second) << ' ' << (mirrored ? second : third) << '\n';
        }
        vertexOffset += vertexCount;
        triangleCount += count;
    }

    void writeEntities(SUEntitiesRef parent, const SUTransformation& world, const std::string& name, std::size_t depth, SUMaterialRef parentMaterial) {
        if (depth > maxDepth) throw std::runtime_error("Les composants SketchUp sont trop imbriqués.");
        bool mirrored = false;
        check(SUTransformationIsMirrored(&world, &mirrored), "Orientation du repère");
        bool groupWritten = false;
        for (const auto face : entities<SUFaceRef>(parent, SUEntitiesGetNumFaces, SUEntitiesGetFaces)) {
            if (!visible(SUFaceToDrawingElement(face))) continue;
            if (!groupWritten) {
                output << "o " << objName(name) << '\n';
                groupWritten = true;
            }
            writeFace(face, world, mirrored, parentMaterial);
        }

        for (const auto group : entities<SUGroupRef>(parent, SUEntitiesGetNumGroups, SUEntitiesGetGroups)) {
            if (!visible(SUGroupToDrawingElement(group))) continue;
            SdkString childName;
            check(SUGroupGetName(group, &childName.ref), "Nom du groupe");
            SUEntitiesRef children = SU_INVALID;
            SUTransformation local, combined;
            check(SUGroupGetTransform(group, &local), "Repère du groupe");
            check(SUTransformationMultiply(&world, &local, &combined), "Composition des repères");
            check(SUGroupGetEntities(group, &children), "Entités du groupe");
            writeEntities(children, combined, childName.text(), depth + 1,
                          inheritedMaterial(SUGroupToDrawingElement(group), parentMaterial));
        }

        for (const auto instance : entities<SUComponentInstanceRef>(parent, SUEntitiesGetNumInstances, SUEntitiesGetInstances)) {
            if (!visible(SUComponentInstanceToDrawingElement(instance))) continue;
            SUComponentDefinitionRef definition = SU_INVALID;
            check(SUComponentInstanceGetDefinition(instance, &definition), "Définition du composant");
            SdkString childName;
            check(SUComponentInstanceGetName(instance, &childName.ref), "Nom de l’instance");
            auto name = childName.text();
            if (name.empty()) {
                check(SUComponentDefinitionGetName(definition, &childName.ref), "Nom du composant");
                name = childName.text();
            }
            SUEntitiesRef children = SU_INVALID;
            SUTransformation local, combined;
            check(SUComponentInstanceGetTransform(instance, &local), "Repère du composant");
            check(SUTransformationMultiply(&world, &local, &combined), "Composition des repères");
            check(SUComponentDefinitionGetEntities(definition, &children), "Entités du composant");
            writeEntities(children, combined, name, depth + 1,
                          inheritedMaterial(SUComponentInstanceToDrawingElement(instance), parentMaterial));
        }
    }

public:
    explicit ObjWriter(std::ostream& out) : output(out) {}

    std::size_t write(SUEntitiesRef parent, const std::string& name) {
        output.imbue(std::locale::classic());
        output << "# Atelier BIM | Maillage SketchUp, metres, axe Y vertical\n" << std::setprecision(12);
        writeEntities(parent, identity, name, 0, SUMaterialRef{});
        if (triangleCount == 0) throw std::runtime_error("Aucune surface 3D visible dans le modèle SketchUp.");
        if (!output) throw std::runtime_error("Écriture du fichier OBJ impossible.");
        return triangleCount;
    }
};

}  // namespace

int main(int argc, char** argv) {
    if (argc != 3) {
        std::cerr << "Utilisation : skp-to-obj <source.skp> <destination.obj>\n";
        return 2;
    }
    try {
        const Session session;
        Model model;
        SUModelLoadStatus loadStatus;
        check(SUModelCreateFromFileWithStatus(&model.ref, argv[1], &loadStatus), "Ouverture du fichier SKP");
        if (loadStatus == SUModelLoadStatus_Success_MoreRecent) {
            throw std::runtime_error("Cette version SKP demande une version plus récente du SDK SketchUp.");
        }
        SUEntitiesRef root = SU_INVALID;
        check(SUModelGetEntities(model.ref, &root), "Entités du modèle");
        std::ofstream output(argv[2]);
        if (!output) throw std::runtime_error("Impossible de créer la destination OBJ.");
        const auto count = ObjWriter(output).write(root, std::filesystem::path(argv[1]).stem().string());
        output.close();
        if (!output) throw std::runtime_error("Impossible de terminer l’écriture du fichier OBJ.");
        std::cout << count << " triangles exportés.\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
